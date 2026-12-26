import type {
  AutomationTier,
  CardData,
  CardInstance,
  CompiledCardEffect,
  DeckCardEntry,
  GameState,
  ManaColor,
} from '@/types';

const BASIC_LAND_NAMES = new Set([
  'plains',
  'island',
  'swamp',
  'mountain',
  'forest',
  'wastes',
  'snow-covered plains',
  'snow-covered island',
  'snow-covered swamp',
  'snow-covered mountain',
  'snow-covered forest',
]);

const BIT_LAND = 1 << 0;
const BIT_BASIC_LAND = 1 << 1;
const BIT_CREATURE = 1 << 2;
const BIT_INSTANT = 1 << 3;
const BIT_SORCERY = 1 << 4;
const BIT_ARTIFACT = 1 << 5;
const BIT_ENCHANTMENT = 1 << 6;
const BIT_PLANESWALKER = 1 << 7;
const BIT_LEGENDARY = 1 << 8;
const BIT_EQUIPMENT = 1 << 9;
const BIT_AURA = 1 << 10;
const BIT_VEHICLE = 1 << 11;
const BIT_HAS_LAND_BACK_FACE = 1 << 12;

interface CardTypeFlags {
  name: string;
  typeLine: string;
  cardFaces: CardData['cardFaces'];
  frontFaceTypeLine: string;
  bits: number;
}

const cardTypeFlagsCache = new WeakMap<CardData, CardTypeFlags>();

function computeFrontFaceTypeLine(card: CardData): string {
  if (card.cardFaces && card.cardFaces.length > 0 && card.cardFaces[0]?.typeLine) {
    return card.cardFaces[0].typeLine;
  }
  const slashIdx = card.typeLine.indexOf('//');
  if (slashIdx > 0) {
    return card.typeLine.slice(0, slashIdx).trim();
  }
  return card.typeLine;
}

function getCardTypeFlags(card: CardData): CardTypeFlags {
  const hit = cardTypeFlagsCache.get(card);
  if (
    hit &&
    hit.name === card.name &&
    hit.typeLine === card.typeLine &&
    hit.cardFaces === card.cardFaces
  ) {
    return hit;
  }
  const frontFaceTypeLine = computeFrontFaceTypeLine(card);
  const frontLower = frontFaceTypeLine.toLowerCase();
  const fullLower = card.typeLine.toLowerCase();
  let bits = 0;
  if (frontLower.includes('land')) bits |= BIT_LAND;
  if (frontLower.includes('basic') || BASIC_LAND_NAMES.has(card.name.trim().toLowerCase())) {
    bits |= BIT_BASIC_LAND;
  }
  if (frontLower.includes('creature')) bits |= BIT_CREATURE;
  if (frontLower.includes('instant')) bits |= BIT_INSTANT;
  if (frontLower.includes('sorcery')) bits |= BIT_SORCERY;
  if (fullLower.includes('artifact')) bits |= BIT_ARTIFACT;
  if (fullLower.includes('enchantment')) bits |= BIT_ENCHANTMENT;
  if (fullLower.includes('planeswalker')) bits |= BIT_PLANESWALKER;
  if (fullLower.includes('legendary')) bits |= BIT_LEGENDARY;
  if (fullLower.includes('equipment')) bits |= BIT_EQUIPMENT;
  if (frontLower.includes('aura')) bits |= BIT_AURA;
  if (fullLower.includes('vehicle')) bits |= BIT_VEHICLE;

  let landBackFace = false;
  if (card.cardFaces && card.cardFaces.length > 1) {
    for (let i = 1; i < card.cardFaces.length; i++) {
      if (card.cardFaces[i].typeLine.toLowerCase().includes('land')) {
        landBackFace = true;
        break;
      }
    }
  } else {
    const slashIdx = card.typeLine.indexOf('//');
    if (slashIdx > 0 && fullLower.indexOf('land', slashIdx + 2) !== -1) {
      landBackFace = true;
    }
  }
  if (landBackFace) bits |= BIT_HAS_LAND_BACK_FACE;

  const entry: CardTypeFlags = {
    name: card.name,
    typeLine: card.typeLine,
    cardFaces: card.cardFaces,
    frontFaceTypeLine,
    bits,
  };
  cardTypeFlagsCache.set(card, entry);
  return entry;
}

export function getFrontFaceTypeLine(card: CardData): string {
  return getCardTypeFlags(card).frontFaceTypeLine;
}

export function getActiveFaceIndex(instance: CardInstance): number {
  return instance.activeFaceIndex ?? 0;
}

export function getActiveFaceTypeLine(instance: CardInstance): string {
  const faceIdx = instance.activeFaceIndex ?? 0;
  if (
    instance.card.cardFaces &&
    instance.card.cardFaces.length > 0 &&
    instance.card.cardFaces[faceIdx]?.typeLine
  ) {
    return instance.card.cardFaces[faceIdx].typeLine;
  }
  if (faceIdx === 1) {
    const slashIdx = instance.card.typeLine.indexOf('//');
    if (slashIdx > 0) {
      return instance.card.typeLine.slice(slashIdx + 2).trim();
    }
  }
  return getFrontFaceTypeLine(instance.card);
}

/** Return the active face's name for DFC/MDFC permanents (or full name for single-faced cards). */
export function getActiveFaceName(instance: CardInstance): string {
  const card = instance.card;
  if (card.layout === 'split') return card.name;
  const faceIdx = instance.activeFaceIndex ?? 0;
  if (card.cardFaces && card.cardFaces.length > 0 && card.cardFaces[faceIdx]?.name) {
    return card.cardFaces[faceIdx].name;
  }
  const slashIdx = card.name.indexOf(' // ');
  if (slashIdx > 0) {
    return faceIdx === 1 ? card.name.slice(slashIdx + 4).trim() : card.name.slice(0, slashIdx).trim();
  }
  return card.name;
}

/** Return the active face's Oracle text for DFC/MDFC permanents (never leaking the inactive face!). */
export function getActiveFaceOracleText(instance: CardInstance): string {
  const card = instance.card;
  if (card.layout === 'split') return card.oracleText ?? '';
  const faceIdx = instance.activeFaceIndex ?? 0;
  if (card.cardFaces && card.cardFaces.length > 0) {
    const face = card.cardFaces[faceIdx] ?? card.cardFaces[0];
    if (face?.oracleText !== undefined) {
      return face.oracleText;
    }
  }
  const raw = card.oracleText ?? '';
  if ((card.name.includes(' // ') || card.typeLine.includes(' // ')) && /\r?\n\/\/\r?\n|\s+\/\/\s+/.test(raw)) {
    const parts = raw.split(/\r?\n\/\/\r?\n|\s+\/\/\s+/);
    if (parts[faceIdx] !== undefined) {
      return parts[faceIdx].trim();
    }
  }
  return raw;
}

/** Return the active face's starting loyalty string (undefined when the active face is not a Planeswalker). */
export function getActiveFaceLoyalty(instance: CardInstance): string | undefined {
  const card = instance.card;
  const faceIdx = instance.activeFaceIndex ?? 0;
  if (card.cardFaces && card.cardFaces.length > 0) {
    const face = card.cardFaces[faceIdx];
    if (face) {
      if (face.loyalty !== undefined) return face.loyalty;
      if (!face.typeLine.toLowerCase().includes('planeswalker')) return undefined;
    }
  }
  if (!getActiveFaceTypeLine(instance).toLowerCase().includes('planeswalker')) {
    return undefined;
  }
  return card.loyalty;
}

const MANUAL_KNOWN_SUPERTYPES = new Set(['Basic', 'Legendary', 'Snow', 'World', 'Ongoing']);
const MANUAL_KNOWN_CARD_TYPES = new Set([
  'Artifact',
  'Battle',
  'Creature',
  'Enchantment',
  'Instant',
  'Kindred',
  'Land',
  'Planeswalker',
  'Sorcery',
  'Tribal',
]);
const MANUAL_WUBRG_ORDER: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const MANUAL_TAG_SEP = ' | ';

/** Pure boundary-safe internal tag reader matching `sba.ts`'s `getInternalTagValue` without introducing a circular import. */
function readManualNoteTag(notes: string | undefined, key: string): string | null {
  if (!notes || notes.indexOf(key) === -1) return null;
  const prefix = `__${key}:`;
  let searchFrom = 0;
  while (searchFrom < notes.length) {
    const idx = notes.indexOf(prefix, searchFrom);
    if (idx === -1) return null;
    const atBoundary =
      idx === 0 || (idx >= MANUAL_TAG_SEP.length && notes.slice(idx - MANUAL_TAG_SEP.length, idx) === MANUAL_TAG_SEP);
    if (atBoundary) {
      const start = idx + prefix.length;
      const end = notes.indexOf(MANUAL_TAG_SEP, start);
      return (end === -1 ? notes.slice(start) : notes.slice(start, end)).trim();
    }
    searchFrom = idx + 1;
  }
  return null;
}

function isManualTagExpired(notes: string | undefined, expKey: string, turnNumber?: number): boolean {
  if (turnNumber === undefined) return false;
  const raw = readManualNoteTag(notes, expKey);
  if (raw === null) return false;
  const exp = Number.parseInt(raw, 10);
  return Number.isFinite(exp) && turnNumber > exp;
}

/** Return active manual Layer 5 color override (`[]` = colorless), or `null` when absent/expired. */
export function getManualColorOverride(instance: CardInstance, turnNumber?: number): ManaColor[] | null {
  const rawEot = !isManualTagExpired(instance.notes, 'manual_colors_exp', turnNumber)
    ? readManualNoteTag(instance.notes, 'manual_colors_eot')
    : null;
  const raw = rawEot ?? readManualNoteTag(instance.notes, 'manual_colors');
  if (raw === null) return null;
  if (raw === 'NONE' || raw === '') return [];
  const tokens = raw.split(',').map((t) => t.trim());
  return MANUAL_WUBRG_ORDER.filter((c) => tokens.includes(c));
}

/** Return true when `instance` has an active manual Layer 5 color override (respecting optional EOT turn expiry). */
export function isManualColorOverrideActive(instance: CardInstance, turnNumber?: number): boolean {
  return getManualColorOverride(instance, turnNumber) !== null;
}

export interface ManualTypeOverrideState {
  typeLineOverride?: string;
  addedTypes: string[];
  removedTypes: string[];
}

function splitManualCsv(raw: string | null): string[] {
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

/** Return active manual Layer 4 type/subtype override state (combining permanent + active EOT layers), or `null` when absent/expired. */
export function getManualTypeOverride(instance: CardInstance, turnNumber?: number): ManualTypeOverrideState | null {
  const permLine = readManualNoteTag(instance.notes, 'manual_typeline');
  const permAdd = splitManualCsv(readManualNoteTag(instance.notes, 'manual_add_types'));
  const permRem = splitManualCsv(readManualNoteTag(instance.notes, 'manual_rem_types'));

  const eotLine = !isManualTagExpired(instance.notes, 'manual_typeline_exp', turnNumber)
    ? readManualNoteTag(instance.notes, 'manual_typeline_eot')
    : null;
  const eotTypesActive = !isManualTagExpired(instance.notes, 'manual_type_eot_exp', turnNumber);
  const eotAdd = eotTypesActive ? splitManualCsv(readManualNoteTag(instance.notes, 'manual_add_types_eot')) : [];
  const eotRem = eotTypesActive ? splitManualCsv(readManualNoteTag(instance.notes, 'manual_rem_types_eot')) : [];

  const typeLineOverride = eotLine ?? permLine ?? undefined;
  let addedTypes: string[];
  let removedTypes: string[];

  if (eotLine !== null) {
    addedTypes = eotAdd;
    removedTypes = eotRem;
  } else {
    const eotRemLower = new Set(eotRem.map((r) => r.toLowerCase()));
    const eotAddLower = new Set(eotAdd.map((a) => a.toLowerCase()));
    addedTypes = permAdd.filter((a) => !eotRemLower.has(a.toLowerCase()));
    for (const a of eotAdd) {
      if (!addedTypes.some((x) => x.toLowerCase() === a.toLowerCase())) {
        addedTypes.push(a);
      }
    }
    removedTypes = permRem.filter((r) => !eotAddLower.has(r.toLowerCase()));
    for (const r of eotRem) {
      if (!removedTypes.some((x) => x.toLowerCase() === r.toLowerCase())) {
        removedTypes.push(r);
      }
    }
  }

  if (typeLineOverride === undefined && addedTypes.length === 0 && removedTypes.length === 0) {
    return null;
  }
  return {
    typeLineOverride,
    addedTypes,
    removedTypes,
  };
}

/** Return true when `instance` has any active manual Layer 4 type/subtype override (respecting optional EOT turn expiry). */
export function isManualTypeOverrideActive(instance: CardInstance, turnNumber?: number): boolean {
  return getManualTypeOverride(instance, turnNumber) !== null;
}

/** Return true when `instance` has an active manual Layer 6 "loses all abilities" override (respecting optional EOT turn expiry). */
export function hasManualAbilitiesRemoved(instance: CardInstance, turnNumber?: number): boolean {
  if (readManualNoteTag(instance.notes, 'manual_no_abilities') === '1') return true;
  if (
    readManualNoteTag(instance.notes, 'manual_no_abilities_eot') === '1' &&
    !isManualTagExpired(instance.notes, 'manual_no_abilities_exp', turnNumber)
  ) {
    return true;
  }
  return false;
}

/** Return effective manual Layer 7b base P/T overrides (treating expired EOT overrides as undefined). */
export function getEffectiveManualBasePT(
  instance: CardInstance,
  turnNumber?: number,
): { basePower: number | undefined; baseToughness: number | undefined } {
  if (isManualTagExpired(instance.notes, 'manual_base_pt_exp', turnNumber)) {
    return { basePower: undefined, baseToughness: undefined };
  }
  return {
    basePower: instance.basePowerOverride,
    baseToughness: instance.baseToughnessOverride,
  };
}

export interface ManualCharacteristicsSummary {
  colorBadge: string | null;
  typeBadge: string | null;
  abilitiesRemoved: boolean;
  abilitiesRemovedUntilEot: boolean;
}

/** Canonical summary of active manual Layer 4/5/6 overrides for HUD badges & card inspector. */
export function getManualCharacteristicsSummary(
  instance: CardInstance,
  turnNumber?: number,
): ManualCharacteristicsSummary {
  const manualColors = getManualColorOverride(instance, turnNumber);
  const colorBadge =
    manualColors !== null
      ? manualColors.length > 0
        ? `Color: ${manualColors.join('')}`
        : 'Colorless'
      : null;
  const manualType = getManualTypeOverride(instance, turnNumber);
  let typeBadge: string | null = null;
  if (manualType) {
    if (manualType.typeLineOverride) {
      typeBadge = manualType.typeLineOverride;
    } else {
      const segs: string[] = [];
      if (manualType.addedTypes.length) segs.push(...manualType.addedTypes.map((t) => `+${t}`));
      if (manualType.removedTypes.length) segs.push(...manualType.removedTypes.map((t) => `-${t}`));
      typeBadge = segs.join(' ');
    }
  }
  const permNoAb = readManualNoteTag(instance.notes, 'manual_no_abilities') === '1';
  const eotNoAb =
    readManualNoteTag(instance.notes, 'manual_no_abilities_eot') === '1' &&
    !isManualTagExpired(instance.notes, 'manual_no_abilities_exp', turnNumber);
  return {
    colorBadge,
    typeBadge,
    abilitiesRemoved: permNoAb || eotNoAb,
    abilitiesRemovedUntilEot: !permNoAb && eotNoAb,
  };
}

/** Return the permanent's effective colors in WUBRG order (honoring manual color overrides, face-down, and active DFC face). */
export function getEffectiveColors(instance: CardInstance, turnNumber?: number): ManaColor[] {
  const manualColors = getManualColorOverride(instance, turnNumber);
  if (manualColors !== null) {
    return manualColors;
  }
  if (instance.zone === 'battlefield' && instance.faceDown) return [];
  const faceIdx = instance.activeFaceIndex ?? 0;
  const faceColors =
    instance.card.cardFaces && instance.card.cardFaces.length > 0
      ? instance.card.cardFaces[faceIdx]?.colors ?? instance.card.colors
      : instance.card.colors;
  return MANUAL_WUBRG_ORDER.filter((c) => faceColors.includes(c));
}

function normalizeManualTypeToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const titled = trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
  if (MANUAL_KNOWN_SUPERTYPES.has(titled) || MANUAL_KNOWN_CARD_TYPES.has(titled)) {
    return titled;
  }
  return trimmed;
}

/** Return the permanent's effective type line (honoring manual Layer 4 type/subtype overrides, face-down, and active DFC face). */
export function getEffectiveTypeLine(instance: CardInstance, turnNumber?: number): string {
  const manualOverride = getManualTypeOverride(instance, turnNumber);
  const baseLine =
    manualOverride?.typeLineOverride !== undefined
      ? manualOverride.typeLineOverride
      : instance.zone === 'battlefield' && instance.faceDown
        ? 'Creature'
        : getActiveFaceTypeLine(instance);

  if (
    !manualOverride ||
    (manualOverride.addedTypes.length === 0 && manualOverride.removedTypes.length === 0)
  ) {
    return baseLine;
  }

  const slashIdx = baseLine.indexOf('//');
  const primary = (slashIdx >= 0 ? baseLine.slice(0, slashIdx) : baseLine).trim();
  const parts = primary.split(/\s+[—–-]\s+/);
  const leftRaw = (parts[0] ?? '').trim();
  const rightRaw = (parts[1] ?? '').trim();

  let isTokenPrefix = false;
  const supertypes: string[] = [];
  const cardTypes: string[] = [];
  const subtypes: string[] = [];

  for (const w of leftRaw.split(/\s+/)) {
    if (!w) continue;
    const norm = normalizeManualTypeToken(w);
    if (norm.toLowerCase() === 'token') {
      isTokenPrefix = true;
    } else if (MANUAL_KNOWN_SUPERTYPES.has(norm)) {
      if (!supertypes.some((s) => s.toLowerCase() === norm.toLowerCase())) supertypes.push(norm);
    } else if (MANUAL_KNOWN_CARD_TYPES.has(norm)) {
      if (!cardTypes.some((c) => c.toLowerCase() === norm.toLowerCase())) cardTypes.push(norm);
    } else if (!cardTypes.some((c) => c.toLowerCase() === w.toLowerCase())) {
      cardTypes.push(w);
    }
  }

  if (rightRaw) {
    const replaced = /\bTime\s+Lord\b/i.test(rightRaw)
      ? rightRaw.replace(/\bTime\s+Lord\b/gi, 'Time_Lord')
      : rightRaw;
    for (const s of replaced.split(/\s+/)) {
      if (!s) continue;
      const sub = s === 'Time_Lord' ? 'Time Lord' : s;
      if (!subtypes.some((e) => e.toLowerCase() === sub.toLowerCase())) subtypes.push(sub);
    }
  }

  for (const rawAdd of manualOverride.addedTypes) {
    const tok = normalizeManualTypeToken(rawAdd);
    if (!tok) continue;
    if (MANUAL_KNOWN_SUPERTYPES.has(tok)) {
      if (!supertypes.some((s) => s.toLowerCase() === tok.toLowerCase())) supertypes.push(tok);
    } else if (MANUAL_KNOWN_CARD_TYPES.has(tok)) {
      if (!cardTypes.some((c) => c.toLowerCase() === tok.toLowerCase())) cardTypes.push(tok);
    } else if (!subtypes.some((s) => s.toLowerCase() === tok.toLowerCase())) {
      subtypes.push(tok);
    }
  }

  if (manualOverride.removedTypes.length > 0) {
    const remSet = new Set(manualOverride.removedTypes.map((r) => r.trim().toLowerCase()).filter(Boolean));
    for (let i = supertypes.length - 1; i >= 0; i--) {
      if (remSet.has(supertypes[i].toLowerCase())) supertypes.splice(i, 1);
    }
    for (let i = cardTypes.length - 1; i >= 0; i--) {
      if (remSet.has(cardTypes[i].toLowerCase())) cardTypes.splice(i, 1);
    }
    for (let i = subtypes.length - 1; i >= 0; i--) {
      if (remSet.has(subtypes[i].toLowerCase())) subtypes.splice(i, 1);
    }
  }

  const leftOut = [...(isTokenPrefix ? ['Token'] : []), ...supertypes, ...cardTypes].join(' ');
  return subtypes.length > 0 ? `${leftOut} — ${subtypes.join(' ')}` : leftOut;
}

/** True when `instance` is currently a Planeswalker on its active face (respecting manual overrides, clones, DFC `activeFaceIndex` & face-down). */
export function isActivePlaneswalker(instance: CardInstance, turnNumber?: number): boolean {
  if (isManualTypeOverrideActive(instance, turnNumber)) {
    return /\bplaneswalker\b/i.test(getEffectiveTypeLine(instance, turnNumber));
  }
  if (instance.faceDown) return false;
  if (
    instance.zone === 'battlefield' &&
    (instance.counters?.['__sakashima_clone_active'] ?? 0) > 0 &&
    instance.notes?.includes('__clone_card_types:')
  ) {
    for (const part of instance.notes.split(' | ')) {
      const t = part.trim();
      if (t.startsWith('__clone_card_types:')) {
        return t.slice('__clone_card_types:'.length).toLowerCase().includes('planeswalker');
      }
    }
  }
  return getActiveFaceTypeLine(instance).toLowerCase().includes('planeswalker');
}

/** True when `instance` is currently an Artifact on its active face (respecting manual type overrides). */
export function isActiveArtifact(instance: CardInstance, turnNumber?: number): boolean {
  if (isManualTypeOverrideActive(instance, turnNumber)) {
    return /\bartifact\b/i.test(getEffectiveTypeLine(instance, turnNumber));
  }
  if (instance.faceDown) return false;
  return getActiveFaceTypeLine(instance).toLowerCase().includes('artifact');
}

/** True when `instance` is currently an Enchantment on its active face (respecting manual type overrides). */
export function isActiveEnchantment(instance: CardInstance, turnNumber?: number): boolean {
  if (isManualTypeOverrideActive(instance, turnNumber)) {
    return /\benchantment\b/i.test(getEffectiveTypeLine(instance, turnNumber));
  }
  if (instance.faceDown) return false;
  return getActiveFaceTypeLine(instance).toLowerCase().includes('enchantment');
}

/** True when `instance` is currently Legendary on its active face (respecting manual type overrides). */
export function isActiveLegendary(instance: CardInstance, turnNumber?: number): boolean {
  if (isManualTypeOverrideActive(instance, turnNumber)) {
    return /\blegendary\b/i.test(getEffectiveTypeLine(instance, turnNumber));
  }
  if (instance.faceDown) return false;
  return getActiveFaceTypeLine(instance).toLowerCase().includes('legendary');
}

function getCardFaceNamePair(card: CardData): [string, string] | null {
  if (card.cardFaces && card.cardFaces.length >= 2) {
    return [card.cardFaces[0].name ?? '', card.cardFaces[1].name ?? ''];
  }
  const slashIdx = card.name.indexOf(' // ');
  if (slashIdx > 0) {
    return [card.name.slice(0, slashIdx).trim(), card.name.slice(slashIdx + 4).trim()];
  }
  return null;
}

function getCardFaceOraclePair(card: CardData): [string, string] | null {
  if (card.cardFaces && card.cardFaces.length >= 2) {
    const o0 = card.cardFaces[0].oracleText ?? '';
    const o1 = card.cardFaces[1].oracleText ?? '';
    if (o0 || o1) return [o0, o1];
  }
  const raw = card.oracleText ?? '';
  if ((card.name.includes(' // ') || card.typeLine.includes(' // ')) && /\r?\n\/\/\r?\n|\s+\/\/\s+/.test(raw)) {
    const parts = raw.split(/\r?\n\/\/\r?\n|\s+\/\/\s+/);
    if (parts.length >= 2) return [parts[0].trim(), parts[1].trim()];
  }
  return null;
}

function getCardFaceTypePair(card: CardData): [string, string] | null {
  if (card.cardFaces && card.cardFaces.length >= 2) {
    return [card.cardFaces[0].typeLine ?? '', card.cardFaces[1].typeLine ?? ''];
  }
  const slashIdx = card.typeLine.indexOf('//');
  if (slashIdx > 0) {
    return [card.typeLine.slice(0, slashIdx).trim(), card.typeLine.slice(slashIdx + 2).trim()];
  }
  return null;
}

function effectHasTransformSelf(eff: CompiledCardEffect): boolean {
  return eff.actions.some(
    (a) => a.type === 'scripted_handler' && a.scriptId.includes('transform_self')
  );
}

/**
 * Strip ONLY destination face names from imperative/past-participle transform clauses
 * (e.g. `"transform Nissa into Nissa, Sage Animist"`, `"transformed as Reflection of Kiki-Jiki"`,
 * `"transform Ravager of the Fells into Huntmaster of the Fells"`) while:
 * - Preserving the subject BEFORE `into`/`as` (so Face 1 back-to-front abilities keep their owning subject).
 * - Preserving `"when(ever)/as ... transforms into <BackFace>"` trigger headers (which name the owning back face).
 * - Matching exact known face names (even with internal commas) or stopping strictly at `,`/`.`/`;`.
 */
export function stripTransformDestinationNames(text: string, faceNames: readonly string[]): string {
  const sortedFaces = faceNames
    .map((n) => n.trim().replace(/[’‘]/g, "'").toLowerCase())
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length);
  const re =
    /\b((?:transformed|converted)(?:\s+[^.,;]{1,40}?)?\s+(?:as|into)|(?:transform|convert)(?:\s+[^.,;]{1,50}?)?\s+into)\s+/gi;
  let out = '';
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out += text.slice(lastIdx, m.index) + m[1] + ' ';
    const afterStart = m.index + m[0].length;
    const rest = text.slice(afterStart);
    const restLower = rest.toLowerCase();
    let matchedLen = 0;
    for (const fn of sortedFaces) {
      if (restLower.startsWith(fn)) {
        const nextCh = restLower[fn.length];
        if (!nextCh || !/[a-z0-9']/i.test(nextCh)) {
          matchedLen = fn.length;
          break;
        }
      }
    }
    if (matchedLen === 0) {
      const fallback = rest.match(/^[^.,;]+/);
      matchedLen = fallback ? fallback[0].length : 0;
    }
    lastIdx = afterStart + matchedLen;
    re.lastIndex = lastIdx;
  }
  return lastIdx === 0 ? text : out + text.slice(lastIdx);
}

/**
 * Determine whether `eff` belongs to the currently active face of a DFC/MDFC permanent (`activeFaceIndex`: 0 or 1).
 * Single-faced, split, and adventure cards return `true` in O(1) with zero allocation.
 */
export function effectBelongsToActiveFace(
  instance: CardInstance,
  eff: CompiledCardEffect,
  allEffects?: readonly CompiledCardEffect[]
): boolean {
  const card = instance.card;
  if (
    card.layout === 'split' ||
    card.layout === 'adventure' ||
    card.typeLine.toLowerCase().includes('room')
  ) {
    return true;
  }
  const isDfc =
    card.name.includes(' // ') ||
    card.typeLine.includes(' // ') ||
    (card.cardFaces !== undefined && card.cardFaces.length >= 2);
  if (!isDfc) return true;

  const activeIdx: 0 | 1 = (instance.activeFaceIndex ?? 0) === 1 ? 1 : 0;

  // 0. Authoritative compiler-tagged face index (O(1))
  const taggedFace = (eff as CompiledCardEffect & { faceIndex?: 0 | 1 }).faceIndex;
  if (taggedFace === 0 || taggedFace === 1) {
    return activeIdx === taggedFace;
  }

  const desc = (eff.description ?? '').trim();
  const descLower = desc.toLowerCase();

  // 1. Explicit face markers in hand-scripted descriptions (e.g. "+2 (Back):", "Back face Planeswalker:")
  if (/\(back\)|\bback\s+face\b/.test(descLower)) {
    return activeIdx === 1;
  }
  if (/\(front\)|\bfront\s+face\b/.test(descLower)) {
    return activeIdx === 0;
  }

  // 2. Planeswalker loyalty abilities belong strictly to the Planeswalker face
  const typePair = getCardFaceTypePair(card);
  const isLoyaltyDesc =
    eff.id.startsWith('ext_loyalty:') || /^[+−–-](?:\d+|x)\s*:|^0\s*:/i.test(desc);
  if (isLoyaltyDesc && typePair) {
    const f0Pw = typePair[0].toLowerCase().includes('planeswalker');
    const f1Pw = typePair[1].toLowerCase().includes('planeswalker');
    if (f1Pw && !f0Pw) return activeIdx === 1;
    if (f0Pw && !f1Pw) return activeIdx === 0;
  }

  // 3. Per-face Oracle text matching (exact for Oracle-compiled & dual-face cardFaces entries)
  const oraclePair = getCardFaceOraclePair(card);
  if (oraclePair) {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
    const o0 = norm(oraclePair[0]);
    const o1 = norm(oraclePair[1]);
    const dNorm = norm(desc);
    if (dNorm.length >= 8) {
      // 3a. Check line-anchored ability match FIRST so a front-face static line ("Instant and sorcery spells you cast cost {1} less to cast.")
      // NEVER falsely matches an embedded back-face loyalty clause ("+1: Until your next turn, instant and sorcery spells you cast cost {1} less to cast.")!
      const lines0 = oraclePair[0].split(/\r?\n/).map(norm).filter(Boolean);
      const lines1 = oraclePair[1].split(/\r?\n/).map(norm).filter(Boolean);
      const line0 = lines0.some((l) => l === dNorm || l.startsWith(dNorm));
      const line1 = lines1.some((l) => l === dNorm || l.startsWith(dNorm));
      if (line0 && !line1) return activeIdx === 0;
      if (line1 && !line0) return activeIdx === 1;

      // 3b. Check exact full-string match next to avoid 48-char prefix collisions between faces (e.g. Sygg / Ashling / Brigid)!
      const exact0 = o0.includes(dNorm);
      const exact1 = o1.includes(dNorm);
      if (exact0 && !exact1) return activeIdx === 0;
      if (exact1 && !exact0) return activeIdx === 1;
      if (exact0 && exact1) {
        if (allEffects) {
          const sameDescIndices = allEffects
            .map((e, idx) => (norm(e.description ?? '') === dNorm && e.timing === eff.timing ? idx : -1))
            .filter((idx) => idx !== -1);
          // If only 1 compiled effect carries this shared text (printed on both faces), keep it active on BOTH faces!
          if (sameDescIndices.length <= 1) return true;
          const myIdx = allEffects.findIndex((e) => e.id === eff.id);
          // Identical ability compiled twice (e.g. Tovolar draw trigger): 1st -> face 0, 2nd -> face 1
          if (myIdx !== -1 && myIdx !== sameDescIndices[0]) {
            return activeIdx === 1;
          }
          return activeIdx === 0;
        }
        return true;
      }
      // 3c. Fall back to 48-char prefix probe ONLY when neither face matched the full description string
      const probe = dNorm.length > 48 ? dNorm.slice(0, 48) : dNorm;
      const in0 = o0.includes(probe);
      const in1 = o1.includes(probe);
      if (in0 && !in1) return activeIdx === 0;
      if (in1 && !in0) return activeIdx === 1;
    }
    // Check unique mana cost signature (e.g. "{X}{R}{G}:", "{3}{B}:", "{4}{U}{B}{R}:")
    const costMatch = desc.match(/^(\{[^}]+\}(?:\{[^}]+\})*(?:,\s*\{T\})?)\s*:/i);
    if (costMatch) {
      const costLower = costMatch[1].toLowerCase();
      const cIn0 = o0.includes(costLower);
      const cIn1 = o1.includes(costLower);
      if (cIn0 && !cIn1) return activeIdx === 0;
      if (cIn1 && !cIn0) return activeIdx === 1;
    }
  }

  // 4. Unique face-name mention in description (e.g. "The Prismatic Bridge — ...", "Tergrid's Lantern — ...", "Venom", "Eddie Brock")
  const namePair = getCardFaceNamePair(card);
  if (namePair) {
    const f0Full = namePair[0].toLowerCase();
    const f1Full = namePair[1].toLowerCase();
    const f0Short = f0Full.split(',')[0].trim();
    const f1Short = f1Full.split(',')[0].trim();

    const f1FullUnique = f1Full.length >= 3 && !f0Full.includes(f1Full);
    const f0FullUnique = f0Full.length >= 3 && !f1Full.includes(f0Full);
    const f1ShortUnique = f1Short.length >= 4 && !f0Full.includes(f1Short);
    const f0ShortUnique = f0Short.length >= 4 && !f1Full.includes(f0Short);

    // Strip destination face names in imperative/past-participle transform clauses without swallowing owning subjects
    // or `"when(ever)/as ... transforms into <BackFace>"` trigger headers.
    const descForFaceOwner = stripTransformDestinationNames(descLower, [f0Full, f1Full]);

    const mentionsBack =
      (f1FullUnique && descForFaceOwner.includes(f1Full)) ||
      (f1ShortUnique && new RegExp(`\\b${f1Short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(descForFaceOwner));
    const mentionsFront =
      (f0FullUnique && descForFaceOwner.includes(f0Full)) ||
      (f0ShortUnique && new RegExp(`\\b${f0Short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(descForFaceOwner));

    if (mentionsBack && !mentionsFront) return activeIdx === 1;
    if (mentionsFront && !mentionsBack) return activeIdx === 0;
  }

  // 5. Transform-pivot partitioning for hand-scripted DFCs (`commandersTop1000.ts` / `commandersTop2000.ts`)
  if (allEffects && allEffects.length > 1) {
    const tIdx = allEffects.findIndex((e) => effectHasTransformSelf(e));
    if (tIdx !== -1) {
      const myIdx = allEffects.findIndex((e) => e.id === eff.id);
      if (myIdx !== -1) {
        return myIdx <= tIdx ? activeIdx === 0 : activeIdx === 1;
      }
    }
  }

  // 6. MDFC Spell // Land fallback: mana_ability belongs to the Land face when only back face is a Land
  if (eff.timing === 'mana_ability' && typePair) {
    const f0Land = typePair[0].toLowerCase().includes('land');
    const f1Land = typePair[1].toLowerCase().includes('land');
    if (f1Land && !f0Land) return activeIdx === 1;
  }

  return activeIdx === 0;
}

/** True when a multi-faced card (e.g. MDFC Spell // Land like Fell the Profane // Fell Mire) has a Land back face. */
export function hasLandBackFace(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_HAS_LAND_BACK_FACE) !== 0;
}

export function isLand(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_LAND) !== 0;
}

export function isActiveLand(instance: CardInstance, turnNumber?: number): boolean {
  if (isManualTypeOverrideActive(instance, turnNumber)) {
    return /\bland\b/i.test(getEffectiveTypeLine(instance, turnNumber));
  }
  if (instance.faceDown) return false;
  if (instance.activeFaceIndex === undefined) {
    return (getCardTypeFlags(instance.card).bits & BIT_LAND) !== 0;
  }
  return getActiveFaceTypeLine(instance).toLowerCase().includes('land');
}

export function isBasicLand(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_BASIC_LAND) !== 0;
}

export function isCreature(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_CREATURE) !== 0;
}

/** Return true when `instance` is a Vehicle currently animated by Crew this turn (CR 702.122). */
export function isCrewedVehicle(instance: CardInstance, turnNumber: number): boolean {
  if (instance.zone !== 'battlefield') return false;
  if ((getCardTypeFlags(instance.card).bits & BIT_VEHICLE) === 0) return false;
  if (!instance.notes || !instance.notes.includes('__crewed_')) return false;
  const t = String(turnNumber);
  for (const part of instance.notes.split(' | ')) {
    const trimmed = part.trim();
    if (trimmed === `__crewed_until_eot:${t}` || trimmed === `__crewed_turn:${t}`) {
      return true;
    }
  }
  return false;
}

/** Return true when `instance` is currently a creature on the battlefield (including manual type overrides, clones, crewed Vehicles, face-down creatures, base P/T animated permanents & transformed back faces). */
export function isActiveCreature(instance: CardInstance, turnNumber: number): boolean {
  const manualType = instance.zone === 'battlefield' ? getManualTypeOverride(instance, turnNumber) : null;
  if (manualType) {
    const effType = getEffectiveTypeLine(instance, turnNumber);
    if (/\bcreature\b/i.test(effType)) return true;
    const explicitlyRemovedCrea = manualType.removedTypes.some((t) => t.trim().toLowerCase() === 'creature');
    if (explicitlyRemovedCrea || manualType.typeLineOverride !== undefined) {
      return false;
    }
  }
  if (instance.zone === 'battlefield' && instance.faceDown) return true;
  if (
    instance.zone === 'battlefield' &&
    instance.notes &&
    (instance.notes.includes('__not_a_creature:1') ||
      instance.notes.includes('__enduring_noncreature_enchantment:1') ||
      instance.notes.includes('__enduring_enchantment_only:1'))
  ) {
    return false;
  }
  // Weeping Angel (CR 613.7): compare exact timestamp against any __animated_creature_turn on the same turn!
  if (
    instance.zone === 'battlefield' &&
    instance.notes &&
    instance.notes.includes(`__weeping_angel_not_creature_eot:${turnNumber}`)
  ) {
    const waMatch = instance.notes.match(
      new RegExp(`__weeping_angel_not_creature_eot:${turnNumber}(?:@(\\d+))?(?:\\s*\\||$)`)
    );
    if (waMatch) {
      const waSeq = waMatch[1] ? parseInt(waMatch[1], 10) : Number.MAX_SAFE_INTEGER;
      const animMatch = instance.notes.match(
        new RegExp(`__animated_creature_turn:${turnNumber}(?::\\d+/\\d+)?(?:@(\\d+))?(?:\\s*\\||$)`)
      );
      if (animMatch) {
        const animSeq = animMatch[1] ? parseInt(animMatch[1], 10) : 0;
        if (animSeq > waSeq) {
          return true;
        }
      }
      return false;
    }
  }
  const effManualBase = getEffectiveManualBasePT(instance, turnNumber);
  if (
    instance.zone === 'battlefield' &&
    (instance.counters?.['__sakashima_clone_active'] ?? 0) > 0 &&
    instance.notes?.includes('__clone_card_types:')
  ) {
    for (const part of instance.notes.split(' | ')) {
      const t = part.trim();
      if (t.startsWith('__clone_card_types:')) {
        const hasCrea = t.slice('__clone_card_types:'.length).toLowerCase().includes('creature');
        return (
          hasCrea ||
          (effManualBase.basePower !== undefined && effManualBase.baseToughness !== undefined)
        );
      }
    }
  }
  if (
    instance.zone === 'battlefield' &&
    effManualBase.basePower !== undefined &&
    effManualBase.baseToughness !== undefined
  ) {
    return true;
  }
  if (instance.zone === 'battlefield' && instance.notes?.includes(`__animated_land_eot:${turnNumber}:`)) {
    return true;
  }
  if (
    instance.zone === 'battlefield' &&
    instance.notes &&
    (instance.notes.includes('__oko_elk:1') ||
      instance.notes.includes(`__animated_creature_turn:${turnNumber}:`) ||
      instance.notes.includes(`__animated_creature_turn:${turnNumber}@`) ||
      instance.notes.includes(`__animated_creature_turn:${turnNumber} |`) ||
      instance.notes.endsWith(`__animated_creature_turn:${turnNumber}`) ||
      instance.notes.includes(`__cursed_mirror_copy_turn:${turnNumber} |`) ||
      instance.notes.endsWith(`__cursed_mirror_copy_turn:${turnNumber}`))
  ) {
    return true;
  }
  if (instance.zone === 'battlefield' && instance.notes?.includes('__pt_equals_own_lands:1')) {
    return true;
  }
  if (instance.zone === 'battlefield' && (instance.counters?.['__sakashima_clone_active'] ?? 0) > 0 && instance.notes) {
    const m = instance.notes.match(/__sakashima_copy_type:([^|]+)/);
    if (m) {
      return m[1].toLowerCase().includes('creature');
    }
  }
  if (isCrewedVehicle(instance, turnNumber)) return true;
  if (instance.activeFaceIndex !== undefined) {
    return getActiveFaceTypeLine(instance).toLowerCase().includes('creature');
  }
  return isCreature(instance.card);
}

/** Return true when `instance`'s currently active face (or active Clone copy type) is an Aura (handles DFCs & Clones). */
export function isActiveAura(instance: CardInstance): boolean {
  if (instance.zone === 'battlefield' && instance.faceDown) return false;
  if (instance.zone === 'battlefield' && (instance.counters?.['__sakashima_clone_active'] ?? 0) > 0 && instance.notes) {
    const m = instance.notes.match(/__sakashima_copy_type:([^|]+)/);
    if (m) {
      return m[1].toLowerCase().includes('aura');
    }
  }
  if (instance.activeFaceIndex !== undefined) {
    return getActiveFaceTypeLine(instance).toLowerCase().includes('aura');
  }
  return isAura(instance.card);
}

export function isInstant(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_INSTANT) !== 0;
}

export function isSorcery(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_SORCERY) !== 0;
}

export function isArtifact(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_ARTIFACT) !== 0;
}

export function isEnchantment(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_ENCHANTMENT) !== 0;
}

export function isPlaneswalker(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_PLANESWALKER) !== 0;
}

export function isLegendary(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_LEGENDARY) !== 0;
}

export function isEquipment(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_EQUIPMENT) !== 0;
}

export function isAura(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_AURA) !== 0;
}

export function isPermanentCard(card: CardData): boolean {
  const bits = getCardTypeFlags(card).bits;
  return (bits & (BIT_INSTANT | BIT_SORCERY)) === 0;
}

export function parseStatNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  const parsed = parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function hasKeyword(keywords: readonly string[], target: string): boolean {
  if (keywords.length === 0) return false;
  const lower = target.toLowerCase();
  for (let i = 0; i < keywords.length; i++) {
    const k = keywords[i];
    if (k === target || k === lower || k.toLowerCase() === lower) return true;
  }
  return false;
}

export function hasFlash(card: CardData, effectiveKeywords?: readonly string[]): boolean {
  if (effectiveKeywords && hasKeyword(effectiveKeywords, 'flash')) return true;
  if (hasKeyword(card.keywords, 'flash')) return true;
  const oracle = card.cardFaces?.[0]?.oracleText ?? card.oracleText ?? '';
  // Match ONLY standalone Flash keyword line/token — NEVER match "as though it/they had flash" (Radagast, Vedalken Orrery, Vivien)!
  return /(?:^|\n|,)\s*flash(?:\s*(?:\(|,|$|\n))/i.test(oracle);
}

/**
 * Callback hook registered by compiler.ts to avoid circular imports while allowing
 * cardUtils to evaluate static anthems and equipment buffs dynamically.
 */
type StaticEffectsResolver = (card: CardData) => {
  tier: AutomationTier;
  effects: CompiledCardEffect[];
};

export interface LayerCharacteristicsView {
  power: number | null;
  toughness: number | null;
  basePower: number | null;
  baseToughness: number | null;
  keywords: string[];
  colors?: readonly string[];
  isCreature: boolean;
  abilitiesRemoved: boolean;
}

type LayerCharacteristicsResolver = (
  state: GameState,
  instanceId: string
) => LayerCharacteristicsView | null;

type LayerBatchResolver = (
  state: GameState
) => Record<string, LayerCharacteristicsView>;

type DynamicStaticPTResolver = (
  state: GameState,
  instanceId: string,
  options?: {
    skipLayerHandledCdas?: boolean;
    skipLayerHandledGlobalDebuffs?: boolean;
    batchCacheKey?: object | null;
  }
) => { power: number; toughness: number };

type DynamicStaticKeywordsResolver = (
  state: GameState,
  instanceId: string,
  batchCacheKey?: object | null
) => string[];

let staticEffectsResolver: StaticEffectsResolver | null = null;
let layerCharacteristicsResolver: LayerCharacteristicsResolver | null = null;
let layerBatchResolver: LayerBatchResolver | null = null;
let dynamicStaticPTResolver: DynamicStaticPTResolver | null = null;
let dynamicStaticKeywordsResolver: DynamicStaticKeywordsResolver | null = null;

export function registerStaticEffectsResolver(resolver: StaticEffectsResolver): void {
  staticEffectsResolver = resolver;
}

export function registerLayerCharacteristicsResolver(
  resolver: LayerCharacteristicsResolver
): void {
  layerCharacteristicsResolver = resolver;
}

export function registerLayerBatchResolver(resolver: LayerBatchResolver): void {
  layerBatchResolver = resolver;
}

export function registerDynamicStaticResolvers(resolvers: {
  evaluatePTBonus: DynamicStaticPTResolver;
  evaluateKeywords: DynamicStaticKeywordsResolver;
}): void {
  dynamicStaticPTResolver = resolvers.evaluatePTBonus;
  dynamicStaticKeywordsResolver = resolvers.evaluateKeywords;
}

const GLOBAL_LAYER_EFFECT_NAMES = new Set<string>([
  'blood moon',
  'magus of the moon',
  'harbinger of the seas',
  'urborg, tomb of yawgmoth',
  'yavimaya, cradle of growth',
  'ashaya, soul of the wild',
  'dryad of the ilysian grove',
  'mycosynth lattice',
  'enchanted evening',
  'song of the dryads',
  'imprisoned in the moon',
  'humility',
  'dress down',
  'overwhelming splendor',
  'godhead of awe',
  'archetype of imagination',
  'archetype of courage',
  'archetype of finality',
  'archetype of aggression',
  'archetype of endurance',
  "akroma's memorial",
  'eldrazi monument',
  'elesh norn, grand cenobite',
  "mirari's wake",
  "night of souls' betrayal",
  'chromatic lantern',
  'levitation',
  'darksteel mutation',
  'honest work',
  'bad moon',
  'favorable winds',
  "sokka's charge",
  'angel of vitality',
  'righteous valkyrie',
  'the warring triad',
  'vadmir, new blood',
  'abomination of llanowar',
  'malignus',
  'ragost, deft gastronaut',
  'rimefeather owl',
  'swampbenders',
  "luxior, giada's gift",
  'ancestral mask',
  "auramancer's guise",
  'combat research',
  "on serra's wings",
  "shardmage's rescue",
  "traveler's cloak",
  'unable to scream',
  'elderfang venom',
  "legion's initiative",
  'paladin class',
  'mirror box',
  'banner of kinship',
  'cursed mirror',
  'indestructibility',
  'minas morgul, dark fortress',
  'heliod, sun-crowned',
  'daxos, blessed by the sun',
  'don andres, the renegade',
  'elvish champion',
  'kefka, dancing mad',
  'codsworth, handy helper',
  'oviya, automech artisan',
  'primordial hydra',
  'skyhunter strike force',
  'stridehangar automaton',
  'teething wurmlet',
  'timber paladin',
  'umbra mystic',
  'valley questcaller',
  'voice of the blessed',
]);

const LAYER_ORACLE_PATTERN =
  /lose(?:s)? all abilities|base power and toughness|nonbasic lands are|all lands are|(?:^|\n)(?:other\s+)?creatures you control get|switch (?:enchanted|equipped) creature's power and toughness|(?:^|\n)(?:all creatures|creatures your opponents control)\s+get\s+[+-]\d+\/[+-]\d+(?!\s+until\s+end\s+of\s+turn)/i;

interface StaticAnthemEntry {
  scope: 'own_creatures' | 'other_own_creatures' | 'equipped_or_enchanted';
  powerMod: number;
  toughnessMod: number;
  keywords?: string[];
}

interface CardStaticFlags {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  power: string | undefined;
  toughness: string | undefined;
  producedMana: readonly string[] | undefined;
  resolver: StaticEffectsResolver | null;
  isGlobalLayerName: boolean;
  hasLayerOraclePattern: boolean;
  isAbilityRemovalSource: boolean;
  hasUnattachedStaticAnthem: boolean;
  hasAttachedStaticAnthem: boolean;
  hasStarStat: boolean;
  isAttachmentPtSwitcher: boolean;
  staticAnthems: readonly StaticAnthemEntry[];
  nonCreatureKeywordRules: readonly NonCreatureKeywordRule[];
}

const EMPTY_STATIC_ANTHEMS: readonly StaticAnthemEntry[] = [];
const cardStaticFlagsCache = new WeakMap<CardData, CardStaticFlags>();

function getCardStaticFlags(card: CardData): CardStaticFlags {
  const hit = cardStaticFlagsCache.get(card);
  if (
    hit &&
    hit.name === card.name &&
    hit.typeLine === card.typeLine &&
    hit.oracleText === card.oracleText &&
    hit.power === card.power &&
    hit.toughness === card.toughness &&
    hit.producedMana === card.producedMana &&
    hit.resolver === staticEffectsResolver
  ) {
    return hit;
  }

  const lowerName = card.name.trim().toLowerCase();
  const oracle = card.oracleText ?? '';
  const oLow = oracle.length > 0 ? oracle.toLowerCase() : '';
  const isGlobalLayerName = GLOBAL_LAYER_EFFECT_NAMES.has(lowerName);
  const hasLayerOraclePattern = oracle.length > 0 && LAYER_ORACLE_PATTERN.test(oracle);
  const isAbilityRemovalSource =
    ABILITY_REMOVAL_SOURCE_NAMES.has(lowerName) ||
    (oLow.length > 0 && (oLow.includes('loses all abilities') || oLow.includes('lose all abilities')));
  const hasStarStat = Boolean(card.power?.includes('*') || card.toughness?.includes('*'));
  const isAttachmentPtSwitcher = Boolean(
    oLow.includes('switch') &&
      /switch (?:enchanted|equipped) creature's power and toughness/i.test(oracle)
  );

  const effects = staticEffectsResolver ? staticEffectsResolver(card).effects : [];
  let anthems: StaticAnthemEntry[] | null = null;
  let hasUnattachedStaticAnthem = false;
  let hasAttachedStaticAnthem = false;

  for (let i = 0; i < effects.length; i++) {
    const eff = effects[i];
    if (eff.timing !== 'static') continue;
    for (let j = 0; j < eff.actions.length; j++) {
      const act = eff.actions[j];
      if (act.type === 'static_anthem') {
        if (act.scope === 'equipped_or_enchanted') hasAttachedStaticAnthem = true;
        else hasUnattachedStaticAnthem = true;
        if (!anthems) anthems = [];
        anthems.push({
          scope: act.scope,
          powerMod: act.powerMod,
          toughnessMod: act.toughnessMod,
          keywords: act.keywords,
        });
      }
    }
  }

  const ncRules = computeNonCreatureKeywordRules(card, lowerName, effects);

  const entry: CardStaticFlags = {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    power: card.power,
    toughness: card.toughness,
    producedMana: card.producedMana,
    resolver: staticEffectsResolver,
    isGlobalLayerName,
    hasLayerOraclePattern,
    isAbilityRemovalSource,
    hasUnattachedStaticAnthem,
    hasAttachedStaticAnthem,
    hasStarStat,
    isAttachmentPtSwitcher,
    staticAnthems: anthems ?? EMPTY_STATIC_ANTHEMS,
    nonCreatureKeywordRules: ncRules,
  };
  cardStaticFlagsCache.set(card, entry);
  return entry;
}

/**
 * Fast O(B) check determining whether `state` has ANY active global or per-permanent CR 613 continuous effect
 * (including CDA star/star stats, attachments, face-down permanents, DFC active faces, base P/T overrides,
 * manual keyword removals, or P/T switches).
 * Preserves 100% exact Layer 1–7 semantics while avoiding O(B^3) work on ordinary boards!
 */
function hasElspethSunsChampionEmblem(state: GameState): boolean {
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.eliminated) continue;
    if (p.emblems?.some((e) => e.id === 'emblem_elspeth_suns_champion')) return true;
    for (let j = 0; j < p.commanders.length; j++) {
      const cmd = state.cards[p.commanders[j]];
      if (cmd?.notes && cmd.notes.includes('emblem_elspeth_suns_champion:')) return true;
    }
    const gy = state.zones.graveyards[p.id];
    if (gy) {
      for (let j = 0; j < gy.length; j++) {
        const c = state.cards[gy[j]];
        if (c?.notes && c.notes.includes('emblem_elspeth_suns_champion:')) return true;
      }
    }
  }
  const bf = state.zones.battlefield;
  for (let i = 0; i < bf.length; i++) {
    const perm = state.cards[bf[i]];
    if (perm?.notes && perm.notes.includes('emblem_elspeth_suns_champion:')) return true;
  }
  return false;
}

export function hasActiveLayerEffects(state: GameState, instanceId?: string): boolean {
  if (hasElspethSunsChampionEmblem(state)) return true;
  if (instanceId) {
    const inst = state.cards[instanceId];
    if (inst) {
      if (
        inst.faceDown ||
        inst.activeFaceIndex !== undefined ||
        inst.basePowerOverride !== undefined ||
        inst.baseToughnessOverride !== undefined ||
        isManualColorOverrideActive(inst, state.turnNumber) ||
        isManualTypeOverrideActive(inst, state.turnNumber) ||
        hasManualAbilitiesRemoved(inst, state.turnNumber) ||
        (inst.removedKeywords && inst.removedKeywords.length > 0) ||
        inst.card.power?.includes('*') ||
        inst.card.toughness?.includes('*') ||
        (inst.counters['__switch_pt'] ?? 0) > 0 ||
        (inst.counters['__sakashima_clone_active'] ?? 0) > 0 ||
        (inst.counters['__phased_out'] ?? 0) > 0 ||
        (inst.counters['shadow'] ?? 0) > 0 ||
        (inst.notes &&
          (inst.notes.includes('__switch_pt') ||
            inst.notes.includes('__oko_elk') ||
            inst.notes.includes('__cursed_mirror_copy_turn:') ||
            inst.notes.includes('__minas_morgul_wraith') ||
            inst.notes.includes('phased_out') ||
            inst.notes.includes('__enduring_enchantment_only') ||
            inst.notes.includes('__added_subtype_bear') ||
            inst.notes.includes('__animated_land_eot') ||
            inst.notes.includes('__animated_creature_turn:') ||
            inst.notes.includes('__not_a_creature') ||
            inst.notes.includes('polymorphists_jest_turn:') ||
            inst.notes.includes('liquimetal_artifact_turn:') ||
            inst.notes.includes('color_override_eot:') ||
            inst.notes.includes('clone_card_types:') ||
            inst.notes.includes('clone_is_') ||
            inst.notes.includes('enduring_noncreature_enchantment') ||
            inst.notes.includes('grave_betrayal_zombie') ||
            inst.notes.includes('storm_of_souls_spirit') ||
            inst.notes.includes('__corrupted_shape') ||
            inst.notes.includes('__whacker_p') ||
            inst.notes.includes('__chosen_land_type:') ||
            inst.notes.includes('__granted_subtypes:') ||
            inst.notes.includes('__pt_equals_own_lands:1') ||
            inst.notes.includes('curious_colossus:') ||
            inst.notes.includes('abilities_removed_eot:') ||
            inst.notes.includes('abilities_removed_until_next_turn:') ||
            inst.notes.includes('base_pt_until_next_turn:') ||
            inst.notes.includes('indestructible_eot:') ||
            inst.notes.includes('indestructible_until_next_turn:') ||
            inst.notes.includes('kws_until_next_turn:') ||
            inst.notes.includes('__weeping_angel_not_creature_eot:') ||
            inst.notes.includes('__sorceress_queen_eot:') ||
            inst.notes.includes('__pupu_base_pow_eot:') ||
            inst.notes.includes('__shadow_dragon_eot:')))
      ) {
        return true;
      }
    }
  }
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const perm = cards[bf[i]];
    if (!perm) continue;
    if (
      perm.faceDown ||
      perm.activeFaceIndex !== undefined ||
      perm.basePowerOverride !== undefined ||
      perm.baseToughnessOverride !== undefined ||
      isManualColorOverrideActive(perm, state.turnNumber) ||
      isManualTypeOverrideActive(perm, state.turnNumber) ||
      hasManualAbilitiesRemoved(perm, state.turnNumber) ||
      (perm.removedKeywords && perm.removedKeywords.length > 0) ||
      (perm.counters['__switch_pt'] ?? 0) > 0 ||
      (perm.counters['__sakashima_clone_active'] ?? 0) > 0 ||
      (perm.counters['shadow'] ?? 0) > 0 ||
      Boolean(
        perm.notes &&
          (perm.notes.includes('__switch_pt') ||
            perm.notes.includes('__oko_elk') ||
            perm.notes.includes('__cursed_mirror_copy_turn:') ||
            perm.notes.includes('__minas_morgul_wraith') ||
            perm.notes.includes('polymorphists_jest_turn:') ||
            perm.notes.includes('liquimetal_artifact_turn:') ||
            perm.notes.includes('color_override_eot:') ||
            perm.notes.includes('clone_card_types:') ||
            perm.notes.includes('clone_is_') ||
            perm.notes.includes('enduring_noncreature_enchantment') ||
            perm.notes.includes('__enduring_enchantment_only') ||
            perm.notes.includes('__added_subtype_bear') ||
            perm.notes.includes('__animated_land_eot') ||
            perm.notes.includes('__animated_creature_turn:') ||
            perm.notes.includes('grave_betrayal_zombie') ||
            perm.notes.includes('storm_of_souls_spirit') ||
            perm.notes.includes('__not_a_creature') ||
            perm.notes.includes('__corrupted_shape') ||
            perm.notes.includes('__whacker_p') ||
            perm.notes.includes('__chosen_land_type:') ||
            perm.notes.includes('__granted_subtypes:') ||
            perm.notes.includes('__pt_equals_own_lands:1') ||
            perm.notes.includes('curious_colossus:') ||
            perm.notes.includes('abilities_removed_eot:') ||
            perm.notes.includes('abilities_removed_until_next_turn:') ||
            perm.notes.includes('base_pt_until_next_turn:') ||
            perm.notes.includes('indestructible_eot:') ||
            perm.notes.includes('indestructible_until_next_turn:') ||
            perm.notes.includes('kws_until_next_turn:') ||
            perm.notes.includes('__weeping_angel_not_creature_eot:') ||
            perm.notes.includes('__sorceress_queen_eot:') ||
            perm.notes.includes('__pupu_base_pow_eot:') ||
            perm.notes.includes('__shadow_dragon_eot:'))
      )
    ) {
      return true;
    }
    if (instanceId && perm.attachedTo === instanceId) return true;
    const flags = getCardStaticFlags(perm.card);
    if (
      flags.isGlobalLayerName ||
      flags.isAbilityRemovalSource ||
      flags.hasLayerOraclePattern ||
      flags.hasUnattachedStaticAnthem ||
      flags.hasStarStat ||
      (flags.hasAttachedStaticAnthem && Boolean(perm.attachedTo)) ||
      (flags.isAttachmentPtSwitcher && Boolean(perm.attachedTo))
    ) {
      return true;
    }
  }
  return false;
}

const PURE_LAND_SUBTYPE_LAYER_NAMES = new Set([
  'urborg, tomb of yawgmoth',
  'yavimaya, cradle of growth',
  'dryad of the ilysian grove',
]);

/**
 * Variant of `hasActiveLayerEffects` tailored for State-Based Actions (CR 704):
 * Pure additive land-subtype granters (Urborg, Yavimaya, Dryad) only matter to SBAs if an Aura
 * is on the battlefield (e.g. Enchant Forest / Enchant Swamp host legality); otherwise they never
 * affect creature toughness, damage, indestructible, deathtouch, planeswalker loyalty, or abilities!
 */
export function hasActiveSbaRelevantLayerEffects(state: GameState): boolean {
  if (hasElspethSunsChampionEmblem(state)) return true;
  const bf = state.zones.battlefield;
  const cards = state.cards;
  let hasPureLandSubtypeSource = false;
  let hasNonSbaAttachedAnthem = false;
  let hasAnyAura = false;
  for (let i = 0; i < bf.length; i++) {
    const perm = cards[bf[i]];
    if (!perm) continue;
    if (isActiveAura(perm)) hasAnyAura = true;
    if (
      perm.faceDown ||
      perm.basePowerOverride !== undefined ||
      perm.baseToughnessOverride !== undefined ||
      isManualTypeOverrideActive(perm, state.turnNumber) ||
      hasManualAbilitiesRemoved(perm, state.turnNumber) ||
      (perm.removedKeywords && perm.removedKeywords.length > 0) ||
      (perm.counters['__switch_pt'] ?? 0) > 0 ||
      (perm.counters['__sakashima_clone_active'] ?? 0) > 0 ||
      (perm.counters['shadow'] ?? 0) > 0 ||
      Boolean(
        perm.notes &&
          (perm.notes.includes('__switch_pt') ||
            perm.notes.includes('__oko_elk') ||
            perm.notes.includes('__cursed_mirror_copy_turn:') ||
            perm.notes.includes('__minas_morgul_wraith') ||
            perm.notes.includes('polymorphists_jest_turn:') ||
            perm.notes.includes('liquimetal_artifact_turn:') ||
            perm.notes.includes('color_override_eot:') ||
            perm.notes.includes('clone_card_types:') ||
            perm.notes.includes('clone_is_') ||
            perm.notes.includes('enduring_noncreature_enchantment') ||
            perm.notes.includes('__enduring_enchantment_only') ||
            perm.notes.includes('__added_subtype_bear') ||
            perm.notes.includes('__animated_land_eot') ||
            perm.notes.includes('__animated_creature_turn:') ||
            perm.notes.includes('grave_betrayal_zombie') ||
            perm.notes.includes('storm_of_souls_spirit') ||
            perm.notes.includes('__not_a_creature') ||
            perm.notes.includes('__corrupted_shape') ||
            perm.notes.includes('__whacker_p') ||
            perm.notes.includes('__granted_subtypes:') ||
            perm.notes.includes('__pt_equals_own_lands:1') ||
            perm.notes.includes('abilities_removed') ||
            perm.notes.includes('curious_colossus:') ||
            perm.notes.includes('base_pt_until_next_turn:') ||
            perm.notes.includes('indestructible_eot:') ||
            perm.notes.includes('indestructible_until_next_turn:') ||
            perm.notes.includes('kws_until_next_turn:') ||
            perm.notes.includes('dress_down') ||
            perm.notes.includes('elk'))
      )
    ) {
      return true;
    }
    // DFC / MDFC active-face inspection: catch back-face */* CDAs, static anthems (Wedding Festivity),
    // ability removal (Poppet Factory), and Disturb Aura buffs while keeping simple MDFC Lands fast!
    if (perm.activeFaceIndex !== undefined && perm.card.cardFaces?.[perm.activeFaceIndex]) {
      const face = perm.card.cardFaces[perm.activeFaceIndex];
      if (face.power?.includes('*') || face.toughness?.includes('*')) return true;
      const faceNameLow = face.name.trim().toLowerCase();
      if (GLOBAL_LAYER_EFFECT_NAMES.has(faceNameLow)) {
        if (PURE_LAND_SUBTYPE_LAYER_NAMES.has(faceNameLow)) {
          hasPureLandSubtypeSource = true;
        } else {
          return true;
        }
      }
      if (ABILITY_REMOVAL_SOURCE_NAMES.has(faceNameLow)) return true;
      const faceOracle = face.oracleText ?? '';
      if (faceOracle.length > 0) {
        if (LAYER_ORACLE_PATTERN.test(faceOracle)) return true;
        const foLow = faceOracle.toLowerCase();
        if (foLow.includes('loses all abilities') || foLow.includes('lose all abilities')) return true;
        if (
          /\b(?:(?:other\s+)?creatures?\s+you\s+control|all\s+creatures|creatures?\s+your\s+opponents\s+control)\s+(?:get\s+[+-]\d+\/[+-]\d+|have\s+[^.\n]*(?:indestructible|deathtouch|protection))/i.test(
            faceOracle
          )
        ) {
          return true;
        }
        if (
          Boolean(perm.attachedTo) &&
          (/\b(?:enchanted|equipped)\s+creature\s+(?:gets\s+[+-]\d+\/[+-]\d+|has\s+base\s+power|loses\s+all\s+abilities|has\s+[^.\n]*(?:indestructible|deathtouch|protection))/i.test(
            faceOracle
          ) ||
            /switch (?:enchanted|equipped) creature's power and toughness/i.test(faceOracle))
        ) {
          return true;
        }
      }
    }
    const flags = getCardStaticFlags(perm.card);
    if (flags.isGlobalLayerName && PURE_LAND_SUBTYPE_LAYER_NAMES.has(perm.card.name.trim().toLowerCase())) {
      hasPureLandSubtypeSource = true;
      if (flags.hasUnattachedStaticAnthem || flags.hasStarStat) return true;
      continue;
    }
    const hasAttachedAnthem = flags.hasAttachedStaticAnthem && Boolean(perm.attachedTo);
    const hasSbaAttachedAnthem =
      hasAttachedAnthem &&
      flags.staticAnthems.some(
        (a) =>
          a.scope === 'equipped_or_enchanted' &&
          (a.powerMod !== 0 ||
            a.toughnessMod !== 0 ||
            Boolean(
              a.keywords?.some((k) => {
                const kl = k.toLowerCase();
                return kl === 'indestructible' || kl === 'deathtouch' || kl.startsWith('protection');
              })
            ))
      );
    if (hasAttachedAnthem && !hasSbaAttachedAnthem) {
      hasNonSbaAttachedAnthem = true;
    }
    if (
      flags.isGlobalLayerName ||
      flags.isAbilityRemovalSource ||
      flags.hasLayerOraclePattern ||
      flags.hasUnattachedStaticAnthem ||
      flags.hasStarStat ||
      hasSbaAttachedAnthem ||
      (flags.isAttachmentPtSwitcher && Boolean(perm.attachedTo))
    ) {
      return true;
    }
  }
  return (hasPureLandSubtypeSource || hasNonSbaAttachedAnthem) && hasAnyAura;
}

const ABILITY_REMOVAL_SOURCE_NAMES = new Set([
  'humility',
  'dress down',
  'blood moon',
  'magus of the moon',
  'harbinger of the seas',
  "kenrith's transformation",
  'darksteel mutation',
  'imprisoned in the moon',
  'song of the dryads',
  'overwhelming splendor',
  'sudden spoiling',
  'oko, thief of crowns',
  'lignify',
  'frogify',
  "kasmina's transmutation",
  'witness protection',
  'unable to scream',
  'eaten by piranhas',
  'deep freeze',
  'ichorid',
  'merfolk trickster',
  'yixlid jailer',
  'polymorphist\'s jest',
  'turn to frog',
  'humble',
  'honest work',
]);

export function boardMayHaveAbilityRemoval(state: GameState): boolean {
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const perm = cards[bf[i]];
    if (!perm) continue;
    if (hasManualAbilitiesRemoved(perm, state.turnNumber)) {
      return true;
    }
    if (
      perm.notes &&
      (perm.notes.includes('abilities_removed') ||
        perm.notes.includes('dress_down') ||
        perm.notes.includes('polymorphists_jest_turn:') ||
        perm.notes.includes('__oko_elk') ||
        perm.notes.includes('elk'))
    ) {
      return true;
    }
    if (getCardStaticFlags(perm.card).isAbilityRemovalSource) return true;
  }
  return false;
}

interface LayerMapAuxCache {
  bfLen: number;
  cardsRef: Record<string, CardInstance>;
  filteredCards?: Record<string, CardInstance> | null;
  anthemSources?: CardInstance[];
  ncKwSources?: CardInstance[];
}

const layerMapAuxCache = new WeakMap<object, LayerMapAuxCache>();

function getLayerMapAuxCache(
  state: GameState,
  batchKey: object
): LayerMapAuxCache {
  let entry = layerMapAuxCache.get(batchKey);
  if (
    !entry ||
    entry.bfLen !== state.zones.battlefield.length ||
    entry.cardsRef !== state.cards
  ) {
    entry = {
      bfLen: state.zones.battlefield.length,
      cardsRef: state.cards,
    };
    layerMapAuxCache.set(batchKey, entry);
  }
  return entry;
}

function getBatchAnthemSources(state: GameState, batchKey?: object | null): CardInstance[] | null {
  if (!batchKey) return null;
  const aux = getLayerMapAuxCache(state, batchKey);
  if (!aux.anthemSources) {
    const list: CardInstance[] = [];
    const bf = state.zones.battlefield;
    const cards = state.cards;
    for (let i = 0; i < bf.length; i++) {
      const perm = cards[bf[i]];
      if (perm && getCardStaticFlags(perm.card).staticAnthems.length > 0) list.push(perm);
    }
    aux.anthemSources = list;
  }
  return aux.anthemSources;
}

/**
 * Build a shallow view of `state` where any battlefield permanent whose abilities were
 * removed in Layer 6 (e.g. Humility / Dress Down) has its ability text blanked so
 * `dynamicStaticPTResolver` / `dynamicStaticKeywordsResolver` never apply buffs from
 * ability-less creatures (like Kaheera or a transformed DFC anthem under Humility) while preserving types/subtypes.
 */
function buildAbilitiesFilteredState(
  state: GameState,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null
): GameState {
  // Fast O(1) memoized path when a read-only batch `precomputedLayerMap` is active.
  // Cache ONLY `filteredCards` (never `GameState`), so live `state.combat`, `state.players`, `state.zones`, etc. are never stale!
  if (precomputedLayerMap) {
    const aux = getLayerMapAuxCache(state, precomputedLayerMap);
    if (aux.filteredCards !== undefined) {
      return aux.filteredCards ? { ...state, cards: aux.filteredCards } : state;
    }
    let mutated = false;
    let nextCards: Record<string, CardInstance> | null = null;
    const bf = state.zones.battlefield;
    const cards = state.cards;
    for (let i = 0; i < bf.length; i++) {
      const bfId = bf[i];
      const chars = precomputedLayerMap[bfId];
      if (!chars?.abilitiesRemoved) continue;
      const perm = cards[bfId];
      if (!perm) continue;
      if (!nextCards) nextCards = { ...cards };
      nextCards[bfId] = {
        ...perm,
        card: {
          ...perm.card,
          name: '__abilities_removed__',
          oracleText: '',
          keywords: [],
          cardFaces: undefined,
        },
      };
      mutated = true;
    }
    aux.filteredCards = mutated && nextCards ? nextCards : null;
    return aux.filteredCards ? { ...state, cards: aux.filteredCards } : state;
  }
  if ((!layerBatchResolver && !layerCharacteristicsResolver) || !boardMayHaveAbilityRemoval(state)) {
    return state;
  }
  const batchMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : layerBatchResolver
        ? layerBatchResolver(state)
        : null;
  let mutated = false;
  let nextCards: Record<string, CardInstance> | null = null;
  for (const bfId of state.zones.battlefield) {
    const bf = state.cards[bfId];
    if (!bf) continue;
    const chars = batchMap ? batchMap[bfId] : layerCharacteristicsResolver?.(state, bfId);
    if (chars?.abilitiesRemoved) {
      if (!nextCards) nextCards = { ...state.cards };
      nextCards[bfId] = {
        ...bf,
        card: {
          ...bf.card,
          name: '__abilities_removed__',
          oracleText: '',
          keywords: [],
          cardFaces: undefined,
        },
      };
      mutated = true;
    }
  }
  return mutated && nextCards ? { ...state, cards: nextCards } : state;
}

function formatStaticKeywordName(raw: string): string {
  const cleaned = raw.replace(/_/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

/**
 * CR 702.73a: Returns true iff `card` itself has the printed Changeling keyword ability.
 * Strictly avoids false positives on cards that merely create tokens "with changeling"
 * (e.g. Maskwood Nexus, Birthing Boughs, Black Market Connections, Crib Swap)!
 */
/**
 * Canonical set of MTG CR 205.3m creature subtypes (lowercase singular).
 * Used by spend-restriction parsers (`mana.ts`, `compilerPatterns.ts`, `compilerV4.ts`) so non-subtype
 * spell qualifiers (`green`, `historic`, `commander`, `snow`, `nonland`, `kicked`, etc.) NEVER falsely
 * compile as `subtype:<word>`.
 */
export const KNOWN_CREATURE_SUBTYPES: ReadonlySet<string> = new Set<string>([
  'advisor', 'aetherborn', 'alien', 'ally', 'angel', 'antelope', 'ape', 'archer', 'archon', 'armadillo',
  'army', 'artificer', 'assassin', 'assembly-worker', 'astartes', 'atog', 'aurochs', 'avatar', 'azra',
  'badger', 'balloon', 'barbarian', 'bard', 'basilisk', 'bat', 'bear', 'beast', 'beaver', 'beeble',
  'beholder', 'berserker', 'bird', 'blinkmoth', 'boar', 'bringer', 'brushwagg', 'camarid', 'camel',
  'capybara', 'caribou', 'carrier', 'cat', 'centaur', 'cephalid', 'child', 'chimera', 'citizen', 'cleric',
  'clown', 'cockatrice', 'construct', 'coward', 'coyote', 'crab', 'crocodile', 'ctan', 'custodes',
  'cyberman', 'cyclops', 'dalek', 'dauthi', 'demigod', 'demon', 'deserter', 'detective', 'devil',
  'dinosaur', 'djinn', 'doctor', 'dog', 'dragon', 'drake', 'dreadnought', 'drone', 'druid', 'dryad',
  'dwarf', 'efreet', 'egg', 'elder', 'eldrazi', 'elemental', 'elephant', 'elf', 'elk', 'employee',
  'eye', 'faerie', 'ferret', 'fish', 'flagbearer', 'fox', 'fractal', 'frog', 'fungus', 'gamer',
  'gargoyle', 'germ', 'giant', 'gith', 'glimmer', 'gnoll', 'gnome', 'goat', 'goblin', 'god', 'golem',
  'gorgon', 'graveborn', 'gremlin', 'griffin', 'guest', 'hag', 'halfling', 'hamster', 'harpy', 'hedgehog',
  'hellion', 'hero', 'hippo', 'hippogriff', 'homarid', 'homunculus', 'horror', 'horse', 'hound', 'human',
  'hydra', 'hyena', 'illusion', 'imp', 'incarnation', 'inkling', 'inquisitor', 'insect', 'jackal',
  'jellyfish', 'juggernaut', 'kavu', 'kirin', 'kithkin', 'klingon', 'knight', 'kobold', 'kor', 'kraken',
  'lamia', 'lammasu', 'leech', 'leviathan', 'lhurgoyf', 'licid', 'lizard', 'llama', 'manticore',
  'masticore', 'mercenary', 'merfolk', 'metathran', 'minion', 'minotaur', 'mite', 'mole', 'monger',
  'mongoose', 'monk', 'monkey', 'moonfolk', 'mouse', 'mutant', 'myr', 'mystic', 'naga', 'nautilus',
  'necron', 'nephilim', 'nightmare', 'nightstalker', 'ninja', 'noble', 'noggle', 'nomad', 'nymph',
  'octopus', 'ogre', 'ooze', 'orb', 'orc', 'orgg', 'otter', 'ouphe', 'outlaw', 'ox', 'oyster', 'pangolin',
  'peasant', 'pegasus', 'pentavite', 'performer', 'pest', 'phelddagrif', 'phoenix', 'phyrexian', 'pilot',
  'pincher', 'pirate', 'plant', 'porcupine', 'possum', 'praetor', 'primarch', 'prism', 'processor',
  'rabbit', 'raccoon', 'ranger', 'rat', 'rebel', 'reflection', 'rhino', 'rigger', 'robot', 'rogue',
  'sable', 'salamander', 'samurai', 'sand', 'saproling', 'satyr', 'scarecrow', 'scientist', 'scion',
  'scorpion', 'scout', 'sculpture', 'serf', 'serpent', 'servo', 'shade', 'shaman', 'shapeshifter',
  'shark', 'sheep', 'siren', 'skeleton', 'skunk', 'slith', 'sliver', 'sloth', 'slug', 'snail', 'snake',
  'soldier', 'soltari', 'spawn', 'specter', 'spellshaper', 'sphinx', 'spider', 'spike', 'spirit',
  'splinter', 'sponge', 'squid', 'squirrel', 'starfish', 'surrakar', 'survivor', 'synth', 'tentacle',
  'tetravite', 'thalakos', 'thopter', 'thrull', 'tiefling', 'toy', 'treefolk', 'trilobite', 'triskelavite',
  'troll', 'turtle', 'tyranid', 'unicorn', 'vampire', 'varmint', 'vedalken', 'villain', 'volver', 'vulcan',
  'wall', 'walrus', 'warlock', 'warrior', 'weasel', 'weird', 'werewolf', 'whale', 'wizard', 'wolf',
  'wolverine', 'wombat', 'worm', 'wraith', 'wurm', 'yeti', 'zombie', 'zubera',
]);

export function hasPrintedChangeling(card: CardData): boolean {
  if ((card.keywords ?? []).some((k) => k.toLowerCase() === 'changeling')) return true;
  const oracle = card.oracleText ?? '';
  if (!oracle) return false;
  return /(?:^|\n)\s*(?:(?:flash|flying|haste|vigilance|trample|deathtouch|lifelink|first strike|double strike|menace|reach|defender|indestructible|hexproof|shroud|ward|prowess),\s*)*changeling(?:\s*\(|[.,;]|$|\n)/i.test(
    oracle
  );
}

function cardMatchesSubtypeOrChangelingBasic(inst: CardInstance, tribe: string): boolean {
  const t = tribe.trim().toLowerCase().replace(/_/g, ' ');
  if (!t) return false;
  const tl = getActiveFaceTypeLine(inst).toLowerCase();
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
  if (hasPrintedChangeling(inst.card) || hasKeyword(inst.grantedKeywords, 'changeling')) {
    return true;
  }
  return false;
}

interface NonCreatureKeywordRule {
  kind: 'anthem' | 'tribal';
  scope: string;
  tribe?: string;
  keywords: string[];
}

const EMPTY_NC_KW_RULES: readonly NonCreatureKeywordRule[] = [];

function computeNonCreatureKeywordRules(
  card: CardData,
  nameLower: string,
  effects: readonly CompiledCardEffect[]
): readonly NonCreatureKeywordRule[] {
  const rules: NonCreatureKeywordRule[] = [];
  if (nameLower === 'avacyn, angel of hope') {
    rules.push({ kind: 'anthem', scope: 'other_own_permanents', keywords: ['Indestructible'] });
  } else if (nameLower === 'darksteel forge') {
    rules.push({ kind: 'anthem', scope: 'own_artifacts', keywords: ['Indestructible'] });
  }

  if (card.oracleText && card.oracleText.length > 0 && !card.typeLine.includes('Basic Land')) {
    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i];
      if (eff.timing !== 'static') continue;
      for (let j = 0; j < eff.actions.length; j++) {
        const act = eff.actions[j];
        if (act.type !== 'scripted_handler') continue;
        const sid = act.scriptId;
        if (sid.startsWith('v4:static:anthem_kw:')) {
          const [, , , scope = '', kwStr = ''] = sid.split(':');
          if (
            scope === 'own_artifacts' ||
            scope === 'other_own_artifacts' ||
            scope === 'own_permanents' ||
            scope === 'other_own_permanents' ||
            scope === 'own_lands' ||
            scope === 'other_own_lands' ||
            scope === 'own_enchantments' ||
            scope === 'other_own_enchantments'
          ) {
            const kws = kwStr.split('+').map(formatStaticKeywordName).filter(Boolean);
            if (kws.length > 0) rules.push({ kind: 'anthem', scope, keywords: kws });
          }
        } else if (sid.startsWith('v4:static:tribal_pt:') || sid.startsWith('static_tribal_anthem:')) {
          const parts = sid.split(':');
          const isV4 = sid.startsWith('v4:static:tribal_pt:');
          const tribe = isV4 ? (parts[3] ?? '') : (parts[1] ?? '');
          const scope = isV4 ? (parts[4] ?? 'own') : (parts[2] ?? 'own');
          const kwStr = isV4 ? (parts[6] ?? '') : (parts[4] ?? '');
          if (kwStr && !/\bcreatures\b/i.test(eff.description)) {
            const kws = kwStr.split('+').map(formatStaticKeywordName).filter(Boolean);
            if (kws.length > 0) rules.push({ kind: 'tribal', scope, tribe, keywords: kws });
          }
        }
      }
    }
  }

  return rules.length > 0 ? rules : EMPTY_NC_KW_RULES;
}

function getNonCreatureKeywordRules(card: CardData): readonly NonCreatureKeywordRule[] {
  return getCardStaticFlags(card).nonCreatureKeywordRules;
}

function collectNonCreatureAndTribalStaticKeywords(
  state: GameState,
  instance: CardInstance,
  skipAbilityRemovedSources: boolean,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null,
  readOnlyBatchKey?: object | null
): string[] {
  if (instance.zone !== 'battlefield') return [];
  const results: string[] = [];
  let targetFlagsComputed = false;
  let targetIsArtifact = false;
  let targetIsEnchantment = false;
  let targetIsLand = false;
  let targetIsCreature = false;
  let abilityRemovalChecked = false;
  let hasAbilityRemoval = false;
  let batchLayerMap: Record<string, LayerCharacteristicsView> | null =
    precomputedLayerMap !== undefined ? precomputedLayerMap : null;

  // Use read-only batch-scoped non-creature keyword source list ONLY when an explicit read-only batch key is active
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? null;
  let sourceList: CardInstance[] | null = null;
  if (activeBatchKey) {
    const aux = getLayerMapAuxCache(state, activeBatchKey);
    if (!aux.ncKwSources) {
      const list: CardInstance[] = [];
      const bf = state.zones.battlefield;
      const cards = state.cards;
      for (let i = 0; i < bf.length; i++) {
        const perm = cards[bf[i]];
        if (perm && getNonCreatureKeywordRules(perm.card).length > 0) list.push(perm);
      }
      aux.ncKwSources = list;
    }
    sourceList = aux.ncKwSources;
  }

  if (sourceList && sourceList.length === 0) return results;

  const bf = state.zones.battlefield;
  const loopLen = sourceList ? sourceList.length : bf.length;
  for (let i = 0; i < loopLen; i++) {
    const src = sourceList ? sourceList[i] : state.cards[bf[i]];
    if (!src || src.faceDown) continue;
    const bfId = src.instanceId;
    const rules = getNonCreatureKeywordRules(src.card);
    if (rules.length === 0) continue;

    if (
      (src.notes && src.notes.includes('__phased_out:')) ||
      (src.counters['__phased_out'] ?? 0) > 0 ||
      (src.counters['phased_out'] ?? 0) > 0
    ) {
      continue;
    }
    if (skipAbilityRemovedSources && (batchLayerMap || layerBatchResolver || layerCharacteristicsResolver)) {
      if (!batchLayerMap && !abilityRemovalChecked) {
        abilityRemovalChecked = true;
        hasAbilityRemoval = boardMayHaveAbilityRemoval(state);
        if (hasAbilityRemoval && layerBatchResolver) {
          batchLayerMap = layerBatchResolver(state);
        }
      }
      const chars = batchLayerMap ? batchLayerMap[bfId] : hasAbilityRemoval ? layerCharacteristicsResolver?.(state, bfId) : null;
      if (chars?.abilitiesRemoved) continue;
    }

    if (!targetFlagsComputed) {
      targetFlagsComputed = true;
      targetIsArtifact = isArtifact(instance.card);
      targetIsEnchantment = isEnchantment(instance.card);
      targetIsLand = isActiveLand(instance);
      targetIsCreature = isActiveCreature(instance, state.turnNumber);
    }

    const sameCtrl = src.controllerId === instance.controllerId;
    const isOther = src.instanceId !== instance.instanceId;

    for (const rule of rules) {
      if (rule.kind === 'anthem') {
        let applies = false;
        if (rule.scope === 'own_artifacts') applies = sameCtrl && targetIsArtifact;
        else if (rule.scope === 'other_own_artifacts') applies = sameCtrl && isOther && targetIsArtifact;
        else if (rule.scope === 'own_permanents') applies = sameCtrl;
        else if (rule.scope === 'other_own_permanents') applies = sameCtrl && isOther;
        else if (rule.scope === 'own_lands') applies = sameCtrl && targetIsLand;
        else if (rule.scope === 'other_own_lands') applies = sameCtrl && isOther && targetIsLand;
        else if (rule.scope === 'own_enchantments') applies = sameCtrl && targetIsEnchantment;
        else if (rule.scope === 'other_own_enchantments') applies = sameCtrl && isOther && targetIsEnchantment;
        if (applies) {
          for (const kw of rule.keywords) results.push(kw);
        }
      } else if (!targetIsCreature && rule.tribe) {
        const scopeMatch = rule.scope === 'other_own' ? sameCtrl && isOther : sameCtrl;
        if (scopeMatch && cardMatchesSubtypeOrChangelingBasic(instance, rule.tribe)) {
          for (const kw of rule.keywords) results.push(kw);
        }
      }
    }
  }
  return results;
}

export interface EffectivePT {
  power: number;
  toughness: number;
  basePower: number;
  baseToughness: number;
  isBuffed: boolean;
  isDamaged: boolean;
  remainingToughness: number;
}

/**
 * Compute live Power / Toughness for a creature instance, incorporating:
 * - base P/T
 * - +1/+1 and -1/-1 counters
 * - permanent powerMod / toughnessMod
 * - temporary until-end-of-turn tempPowerMod / tempToughnessMod
 * - battlefield static anthems & attached equipment/aura buffs
 * - marked damage
 */
export function getEffectivePowerToughness(
  state: GameState,
  instanceId: string,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null,
  readOnlyBatchKey?: object | null
): EffectivePT | null {
  const instance = state.cards[instanceId];
  if (!instance) return null;

  const isFullManual = state.settings.rulesMode === 'full_manual';
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? undefined;

  // Delegate to the full CR 613 Layer 1–7 continuous-effect pipeline in auto mode when any layer effect applies
  const computedFromPre =
    precomputedLayerMap !== undefined ? (precomputedLayerMap?.[instanceId] ?? null) : undefined;
  const shouldUseLayers =
    !isFullManual &&
    (computedFromPre !== undefined
      ? computedFromPre !== null
      : Boolean(layerCharacteristicsResolver && hasActiveLayerEffects(state, instanceId)));

  if (shouldUseLayers) {
    const computed =
      computedFromPre !== undefined
        ? computedFromPre
        : layerCharacteristicsResolver!(state, instanceId);
    if (computed) {
      if (!computed.isCreature && computed.power === null && computed.toughness === null) {
        if (!isCrewedVehicle(instance, state.turnNumber)) {
          return null;
        }
      } else if (computed.power !== null && computed.toughness !== null) {
        const basePower = computed.basePower ?? parseStatNumber(instance.card.power);
        const baseToughness = computed.baseToughness ?? parseStatNumber(instance.card.toughness);
        const filteredState =
          dynamicStaticPTResolver && instance.zone === 'battlefield'
            ? buildAbilitiesFilteredState(state, precomputedLayerMap)
            : state;
        const dynBonus =
          dynamicStaticPTResolver && instance.zone === 'battlefield'
            ? dynamicStaticPTResolver(filteredState, instanceId, {
                skipLayerHandledCdas: true,
                skipLayerHandledGlobalDebuffs: true,
                batchCacheKey: activeBatchKey,
              })
            : { power: 0, toughness: 0 };
        const power = computed.power + dynBonus.power;
        const toughness = computed.toughness + dynBonus.toughness;
        const remainingToughness = toughness - instance.damageMarked;
        const isBuffed = power > basePower || toughness > baseToughness;
        const isDamaged = instance.damageMarked > 0 || toughness < baseToughness;
        return {
          power,
          toughness,
          basePower,
          baseToughness,
          isBuffed,
          isDamaged,
          remainingToughness,
        };
      }
    }
  }

  const effManualBase = getEffectiveManualBasePT(instance, state.turnNumber);
  const hasBaseOverride =
    effManualBase.basePower !== undefined && effManualBase.baseToughness !== undefined;
  const isFaceDownOnBf = instance.zone === 'battlefield' && Boolean(instance.faceDown);

  if (
    instance.zone === 'battlefield' &&
    isManualTypeOverrideActive(instance, state.turnNumber) &&
    !isActiveCreature(instance, state.turnNumber)
  ) {
    return null;
  }

  const isVehicleCard =
    !isCreature(instance.card) && instance.card.typeLine.toLowerCase().includes('vehicle');
  if (isVehicleCard && !isCrewedVehicle(instance, state.turnNumber) && !hasBaseOverride && !isFaceDownOnBf) {
    return null;
  }

  const activeFace =
    !isFaceDownOnBf && instance.activeFaceIndex !== undefined
      ? instance.card.cardFaces?.[instance.activeFaceIndex]
      : undefined;
  const rawPower = isFaceDownOnBf ? '2' : activeFace?.power ?? instance.card.power;
  const rawToughness = isFaceDownOnBf ? '2' : activeFace?.toughness ?? instance.card.toughness;

  if (
    !isActiveCreature(instance, state.turnNumber) &&
    !hasBaseOverride &&
    effManualBase.basePower === undefined &&
    effManualBase.baseToughness === undefined &&
    rawPower === undefined &&
    rawToughness === undefined
  ) {
    return null;
  }

  const basePower =
    effManualBase.basePower !== undefined ? effManualBase.basePower : parseStatNumber(rawPower);
  const baseToughness =
    effManualBase.baseToughness !== undefined
      ? effManualBase.baseToughness
      : parseStatNumber(rawToughness);

  let counterP = 0;
  let counterT = 0;
  const instCounters = instance.counters;
  if (instCounters) {
    for (const counterKey in instCounters) {
      const count = instCounters[counterKey];
      if (!count) continue;
      if (counterKey === '+1/+1') {
        counterP += count;
        counterT += count;
      } else if (counterKey === '-1/-1') {
        counterP -= count;
        counterT -= count;
      } else {
        const ptMatch = counterKey.match(/^([+-]\d+)\/([+-]\d+)$/);
        if (ptMatch) {
          counterP += count * parseInt(ptMatch[1], 10);
          counterT += count * parseInt(ptMatch[2], 10);
        }
      }
    }
  }

  let power = basePower + counterP + instance.powerMod + instance.tempPowerMod;
  let toughness = baseToughness + counterT + instance.toughnessMod + instance.tempToughnessMod;

  if (!isFullManual && instance.zone === 'battlefield') {
    const anthemList = getBatchAnthemSources(state, activeBatchKey);
    const bf = state.zones.battlefield;
    const cards = state.cards;
    const loopLen = anthemList ? anthemList.length : bf.length;
    for (let i = 0; i < loopLen; i++) {
      const other = anthemList ? anthemList[i] : cards[bf[i]];
      if (!other) continue;
      const anthems = getCardStaticFlags(other.card).staticAnthems;
      if (anthems.length === 0) continue;
      for (let j = 0; j < anthems.length; j++) {
        const act = anthems[j];
        if (act.scope === 'own_creatures' && other.controllerId === instance.controllerId) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        } else if (
          act.scope === 'other_own_creatures' &&
          other.controllerId === instance.controllerId &&
          other.instanceId !== instance.instanceId
        ) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        } else if (
          act.scope === 'equipped_or_enchanted' &&
          other.attachedTo === instance.instanceId
        ) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        }
      }
    }
  }

  if (!isFullManual && dynamicStaticPTResolver) {
    const dynBonus = dynamicStaticPTResolver(
      state,
      instanceId,
      activeBatchKey ? { batchCacheKey: activeBatchKey } : undefined
    );
    power += dynBonus.power;
    toughness += dynBonus.toughness;
  }

  // Apply Layer 7d P/T switch if active (`__switch_pt` note tag or counter)
  let switchCount = Math.max(0, instance.counters['__switch_pt'] ?? 0);
  if (typeof instance.notes === 'string' && instance.notes.includes('__switch_pt')) {
    for (const part of instance.notes.split(/[|;,\s]+/)) {
      const t = part.trim().toLowerCase();
      if (t === '__switch_pt' || t === '__switch_pt:1' || t === '__switch_pt:true') {
        switchCount += 1;
      }
    }
  }
  if (switchCount % 2 === 1) {
    const prevP = power;
    power = toughness;
    toughness = prevP;
  }

  const remainingToughness = toughness - instance.damageMarked;
  const isBuffed = power > basePower || toughness > baseToughness;
  const isDamaged = instance.damageMarked > 0 || toughness < baseToughness;

  return {
    power,
    toughness,
    basePower,
    baseToughness,
    isBuffed,
    isDamaged,
    remainingToughness,
  };
}

const DFC_FACE_KEYWORDS = [
  'Flying',
  'First strike',
  'Double strike',
  'Deathtouch',
  'Haste',
  'Hexproof',
  'Indestructible',
  'Lifelink',
  'Menace',
  'Reach',
  'Shroud',
  'Trample',
  'Vigilance',
  'Defender',
  'Flash',
];

/**
 * Extract concrete standalone `Protection from <quality>` keywords from active-face Oracle text
 * (e.g. Scryfall stores `keywords: ['Protection']` on Spectrum Sentinel, Progenitus, True-Name Nemesis,
 * while the actual quality `'Protection from multicolored'` lives in `oracleText`!).
 * Strictly ignores Equipment/Aura grant clauses and triggered/activated EOT grant lines.
 */
export function extractOracleProtectionKeywords(oracleText: string | undefined): string[] {
  if (!oracleText || !/protection\s+from\s+/i.test(oracleText)) return [];
  const out: string[] = [];
  const pushUnique = (kw: string) => {
    if (!out.some((x) => x.toLowerCase() === kw.toLowerCase())) out.push(kw);
  };
  for (const rawLine of oracleText.split(/\r?\n/)) {
    const line = rawLine.replace(/\([^)]*\)/g, '').trim();
    if (!line || !/protection\s+from\s+/i.test(line)) continue;
    // Ignore activated abilities, triggers, and grant clauses ("equipped/enchanted/other ... has protection")
    if (
      line.includes(':') ||
      /^(?:when|whenever|at\s+the\s+beginning|if\s+|as\s+long\s+as|equipped|enchanted|other|creatures|permanents|target)/i.test(line) ||
      /\b(?:gain|gains|has|have)\s+protection\s+from\b/i.test(line)
    ) {
      continue;
    }
    const segs = line.replace(/\.$/, '').split(/,\s*/);
    for (const seg of segs) {
      const m = seg.trim().match(/^protection\s+from\s+(.+)$/i);
      if (!m) continue;
      const body = m[1].trim().toLowerCase();
      // Split compound "white and from blue" / "black and from red" into individual protection keywords
      const qualities = body.split(/\s+and\s+(?:from\s+)?/i).map((q) => q.trim()).filter(Boolean);
      for (const q of qualities) {
        if (
          q === 'white' ||
          q === 'blue' ||
          q === 'black' ||
          q === 'red' ||
          q === 'green' ||
          q === 'multicolored' ||
          q === 'monocolored' ||
          q === 'all colors' ||
          q === 'creatures' ||
          q === 'artifacts' ||
          q === 'instants' ||
          q === 'sorceries' ||
          q === 'everything'
        ) {
          pushUnique(`Protection from ${q}`);
        }
      }
    }
  }
  return out;
}

/** CR 702.16b: Returns true if `targetId` has Protection that prevents targeting by `sourceCardInst` (spell or permanent). */
export function sourceBlockedByTargetProtection(
  state: GameState,
  sourceCardInst: CardInstance | undefined,
  targetId: string,
  layerMap?: Record<string, Pick<LayerCharacteristicsView, 'keywords' | 'abilitiesRemoved' | 'colors' | 'isCreature'>> | null,
  batchCacheKey?: object | null
): boolean {
  if (!sourceCardInst) return false;
  const tgtKws = getEffectiveKeywords(state, targetId, layerMap, batchCacheKey);
  if (tgtKws.length === 0) return false;
  if (hasKeyword(tgtKws, 'protection from everything')) return true;
  if (isInstant(sourceCardInst.card) && hasKeyword(tgtKws, 'protection from instants')) return true;
  if (isSorcery(sourceCardInst.card) && hasKeyword(tgtKws, 'protection from sorceries')) return true;
  const layerSrcColors = sourceCardInst.zone === 'battlefield' ? layerMap?.[sourceCardInst.instanceId]?.colors : undefined;
  const srcColors: readonly string[] =
    layerSrcColors !== undefined
      ? layerSrcColors
      : sourceCardInst.faceDown && sourceCardInst.zone === 'battlefield'
        ? []
        : sourceCardInst.card.colors;
  const coloredList = srcColors.filter((col) => col !== 'C');
  if (coloredList.length >= 2 && hasKeyword(tgtKws, 'protection from multicolored')) return true;
  if (coloredList.length === 1 && hasKeyword(tgtKws, 'protection from monocolored')) return true;
  if (coloredList.length > 0 && hasKeyword(tgtKws, 'protection from all colors')) return true;
  if (coloredList.includes('W') && hasKeyword(tgtKws, 'protection from white')) return true;
  if (coloredList.includes('U') && hasKeyword(tgtKws, 'protection from blue')) return true;
  if (coloredList.includes('B') && hasKeyword(tgtKws, 'protection from black')) return true;
  if (coloredList.includes('R') && hasKeyword(tgtKws, 'protection from red')) return true;
  if (coloredList.includes('G') && hasKeyword(tgtKws, 'protection from green')) return true;
  const srcIsCrea =
    sourceCardInst.zone === 'battlefield'
      ? (layerMap?.[sourceCardInst.instanceId]?.isCreature ?? isActiveCreature(sourceCardInst, state.turnNumber))
      : isCreature(sourceCardInst.card);
  if (srcIsCrea && hasKeyword(tgtKws, 'protection from creatures')) return true;
  const srcIsArt =
    sourceCardInst.zone === 'battlefield'
      ? !sourceCardInst.faceDown && isArtifact(sourceCardInst.card)
      : isArtifact(sourceCardInst.card);
  if (srcIsArt && hasKeyword(tgtKws, 'protection from artifacts')) return true;
  return false;
}

function extractActiveFaceKeywords(instance: CardInstance): string[] {
  if (instance.activeFaceIndex === undefined || !instance.card.cardFaces?.[instance.activeFaceIndex]) {
    return [];
  }
  const faceOracle = instance.card.cardFaces[instance.activeFaceIndex].oracleText ?? '';
  if (!faceOracle) return [];
  const found: string[] = [];
  for (const line of faceOracle.split(/\r?\n/)) {
    const stripped = line.replace(/\([^)]*\)/g, '').replace(/\.$/, '').trim();
    if (!stripped) continue;
    const parts = stripped.split(/,\s*/).map((p) => p.trim());
    if (parts.length === 0) continue;
    const matchedAll = parts.every((part) =>
      DFC_FACE_KEYWORDS.some((kw) => kw.toLowerCase() === part.toLowerCase())
    );
    if (matchedAll) {
      for (const part of parts) {
        const canonical = DFC_FACE_KEYWORDS.find((kw) => kw.toLowerCase() === part.toLowerCase());
        if (canonical) found.push(canonical);
      }
    }
  }
  return found;
}

function hasTurnScopedNoteTag(notes: string | undefined, key: string, turnNumber: number): boolean {
  if (!notes) return false;
  const expected = `__${key}:${turnNumber}`;
  for (const part of notes.split(' | ')) {
    if (part.trim() === expected) return true;
  }
  return false;
}

function applyEotKeywordStrips(
  state: GameState,
  instance: CardInstance,
  keywords: string[]
): string[] {
  if (!instance.notes || keywords.length === 0) return keywords;
  const stripShadowspear = hasTurnScopedNoteTag(instance.notes, 'shadowspear_stripped_turn', state.turnNumber);
  const stripLighthouse = hasTurnScopedNoteTag(instance.notes, 'arcane_lighthouse_stripped_turn', state.turnNumber);
  if (!stripShadowspear && !stripLighthouse) return keywords;
  return keywords.filter((kw) => {
    const low = kw.trim().toLowerCase();
    if (stripShadowspear && (low === 'hexproof' || low === 'indestructible')) return false;
    if (stripLighthouse && (low === 'hexproof' || low === 'shroud')) return false;
    return true;
  });
}

/**
 * Compute all effective keywords currently active on `instanceId`, including
 * intrinsic card keywords, permanent/temp granted keywords, and battlefield
 * static anthems / attached Equipment & Auras.
 */
export function getEffectiveKeywords(
  state: GameState,
  instanceId: string,
  precomputedLayerMap?: Record<string, Pick<LayerCharacteristicsView, 'keywords' | 'abilitiesRemoved'>> | null,
  readOnlyBatchKey?: object | null
): string[] {
  const instance = state.cards[instanceId];
  if (!instance) return [];

  const isFullManual = state.settings.rulesMode === 'full_manual';
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? undefined;
  const isFaceDownOnBf = instance.zone === 'battlefield' && Boolean(instance.faceDown);
  const removedSet = new Set(
    (instance.removedKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  );
  const activeFaceKeywords = isFaceDownOnBf
    ? []
    : [
        ...extractActiveFaceKeywords(instance),
        ...extractOracleProtectionKeywords(getActiveFaceOracleText(instance)),
        ...(instance.card.name.trim().toLowerCase() === 'spectrum sentinel' ? ['Protection from multicolored'] : []),
      ];

  // Delegate battlefield keyword evaluation to CR 613 Layer 6 in auto mode when any layer effect applies
  const computedFromPre =
    precomputedLayerMap !== undefined ? (precomputedLayerMap?.[instanceId] ?? null) : undefined;
  const shouldUseLayers =
    !isFullManual &&
    instance.zone === 'battlefield' &&
    (computedFromPre !== undefined
      ? computedFromPre !== null
      : Boolean(layerCharacteristicsResolver && hasActiveLayerEffects(state, instanceId)));

  if (shouldUseLayers) {
    const computed =
      computedFromPre !== undefined
        ? computedFromPre
        : layerCharacteristicsResolver!(state, instanceId);
    if (computed) {
      const merged = new Map<string, string>();
      for (const kw of computed.keywords) {
        const trimmed = kw.trim();
        if (trimmed && !removedSet.has(trimmed.toLowerCase())) {
          merged.set(trimmed.toLowerCase(), trimmed);
        }
      }
      if (!computed.abilitiesRemoved && !isFaceDownOnBf) {
        for (const kw of activeFaceKeywords) {
          const trimmed = kw.trim();
          const key = trimmed.toLowerCase();
          if (trimmed && !removedSet.has(key) && !merged.has(key)) {
            merged.set(key, trimmed);
          }
        }
        if (dynamicStaticKeywordsResolver) {
          const filteredState = buildAbilitiesFilteredState(
            state,
            precomputedLayerMap as Record<string, LayerCharacteristicsView> | null | undefined
          );
          for (const kw of dynamicStaticKeywordsResolver(filteredState, instanceId, activeBatchKey)) {
            const trimmed = kw.trim();
            const key = trimmed.toLowerCase();
            if (trimmed && !removedSet.has(key) && !merged.has(key)) {
              merged.set(key, trimmed);
            }
          }
        }
        for (const kw of collectNonCreatureAndTribalStaticKeywords(
          state,
          instance,
          true,
          precomputedLayerMap as Record<string, LayerCharacteristicsView> | null | undefined,
          activeBatchKey
        )) {
          const trimmed = kw.trim();
          const key = trimmed.toLowerCase();
          if (trimmed && !removedSet.has(key) && !merged.has(key)) {
            merged.set(key, trimmed);
          }
        }
      }
      return applyEotKeywordStrips(state, instance, Array.from(merged.values()));
    }
  }

  const seen = new Map<string, string>();
  const addKw = (kw: string) => {
    const trimmed = kw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (removedSet.has(key)) return;
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  };

  const manualAbilitiesRemoved = hasManualAbilitiesRemoved(instance, state.turnNumber);

  if (!isFaceDownOnBf && !manualAbilitiesRemoved) {
    for (const kw of instance.card.keywords) addKw(kw);
    for (const kw of activeFaceKeywords) addKw(kw);
  }
  for (const kw of instance.grantedKeywords) addKw(kw);
  for (const kw of instance.tempGrantedKeywords ?? []) addKw(kw);

  if (!isFullManual && instance.zone === 'battlefield' && isCreature(instance.card)) {
    const anthemList = getBatchAnthemSources(state, activeBatchKey);
    const bf = state.zones.battlefield;
    const cards = state.cards;
    const loopLen = anthemList ? anthemList.length : bf.length;
    for (let i = 0; i < loopLen; i++) {
      const other = anthemList ? anthemList[i] : cards[bf[i]];
      if (!other) continue;
      const anthems = getCardStaticFlags(other.card).staticAnthems;
      if (anthems.length === 0) continue;
      for (let j = 0; j < anthems.length; j++) {
        const act = anthems[j];
        if (!act.keywords || act.keywords.length === 0) continue;
        const applies =
          (act.scope === 'own_creatures' && other.controllerId === instance.controllerId) ||
          (act.scope === 'other_own_creatures' &&
            other.controllerId === instance.controllerId &&
            other.instanceId !== instance.instanceId) ||
          (act.scope === 'equipped_or_enchanted' && other.attachedTo === instance.instanceId);
        if (applies) {
          for (let k = 0; k < act.keywords.length; k++) addKw(act.keywords[k]);
        }
      }
    }
  }

  if (!isFullManual && dynamicStaticKeywordsResolver && instance.zone === 'battlefield') {
    for (const kw of dynamicStaticKeywordsResolver(state, instanceId, activeBatchKey)) {
      addKw(kw);
    }
  }

  if (!isFullManual && instance.zone === 'battlefield') {
    for (const kw of collectNonCreatureAndTribalStaticKeywords(
      state,
      instance,
      false,
      undefined,
      activeBatchKey
    )) {
      addKw(kw);
    }
  }

  return applyEotKeywordStrips(state, instance, Array.from(seen.values()));
}

/** Sum the effective power of all non-phased creatures currently on the battlefield controlled by `playerId`. */
export function getPlayerBoardPower(state: GameState, playerId: string): number {
  let total = 0;
  let boardLayerMap: Record<string, LayerCharacteristicsView> | null | undefined;
  const boardReadBatch = {};
  const isFullManual = state.settings.rulesMode === 'full_manual';
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || inst.controllerId !== playerId) continue;
    if (
      inst.phasedOut ||
      (inst.notes && inst.notes.includes('__phased_out:')) ||
      (inst.counters['__phased_out'] ?? 0) > 0 ||
      (inst.counters['phased_out'] ?? 0) > 0
    ) {
      continue;
    }
    if (boardLayerMap === undefined) {
      boardLayerMap =
        !isFullManual && layerBatchResolver && hasActiveLayerEffects(state)
          ? layerBatchResolver(state)
          : null;
    }
    const isCrea = boardLayerMap?.[id]
      ? boardLayerMap[id].isCreature
      : isActiveCreature(inst, state.turnNumber);
    if (!isCrea) continue;
    const pt = getEffectivePowerToughness(state, id, boardLayerMap, boardReadBatch);
    if (pt) {
      total += Math.max(0, pt.power);
    }
  }
  return total;
}

/** Build a fallback CardData object when a DeckCardEntry lacks hydrated Scryfall metadata. */
export function createFallbackCardData(entry: DeckCardEntry): CardData {
  const lower = entry.cardName.trim().toLowerCase();
  const basicMap: Record<string, { mana: ManaColor; sub: string }> = {
    plains: { mana: 'W', sub: 'Plains' },
    island: { mana: 'U', sub: 'Island' },
    swamp: { mana: 'B', sub: 'Swamp' },
    mountain: { mana: 'R', sub: 'Mountain' },
    forest: { mana: 'G', sub: 'Forest' },
    wastes: { mana: 'C', sub: 'Wastes' },
  };
  const basic = basicMap[lower];
  if (basic) {
    return {
      id: entry.scryfallId ?? `fallback-${lower}`,
      oracleId: `fallback-oracle-${lower}`,
      name: entry.cardName,
      manaCost: '',
      cmc: 0,
      typeLine: basic.sub === 'Wastes' ? 'Basic Land' : `Basic Land — ${basic.sub}`,
      oracleText: `({T}: Add {${basic.mana}}.)`,
      colors: [],
      colorIdentity: basic.mana === 'C' ? [] : [basic.mana],
      keywords: [],
      producedMana: [basic.mana],
      legalities: { commander: 'legal' },
      set: 'fnd',
      collectorNumber: '0',
      layout: 'normal',
    };
  }

  return {
    id: entry.scryfallId ?? `fallback-${lower.replace(/[^a-z0-9]+/g, '-')}`,
    oracleId: `fallback-oracle-${lower.replace(/[^a-z0-9]+/g, '-')}`,
    name: entry.cardName,
    manaCost: '{2}',
    cmc: 2,
    typeLine: entry.isCommander ? 'Legendary Creature' : 'Artifact',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    power: entry.isCommander ? '3' : undefined,
    toughness: entry.isCommander ? '3' : undefined,
    legalities: { commander: 'legal' },
    set: 'unk',
    collectorNumber: '0',
    layout: 'normal',
    canBeCommander: entry.isCommander,
  };
}

const tokenCardDataCache = new Map<string, CardData>();

/** Create a token CardInstance on the battlefield (interns immutable token CardData templates for WeakMap cache reuse). */
export function createTokenCardInstance(params: {
  instanceId: string;
  controllerId: string;
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine?: string;
  keywords?: string[];
  oracleText?: string;
  tapped?: boolean;
  turnNumber: number;
}): CardInstance {
  const typeLine = params.typeLine ?? 'Token Creature';
  const isCreatureToken = typeLine.toLowerCase().includes('creature');
  const kwList = params.keywords ?? [];
  const isTreasure = params.name.toLowerCase() === 'treasure';
  const resolvedOracleText =
    params.oracleText ??
    (isTreasure
      ? '{T}, Sacrifice this artifact: Add one mana of any color.'
      : kwList.join(', '));
  const cacheKey = `${params.name}|${typeLine}|${isCreatureToken ? `${params.power}/${params.toughness}` : 'nc'}|${params.colors.join(',')}|${kwList.join(',')}|${resolvedOracleText}`;
  let card = tokenCardDataCache.get(cacheKey);
  if (!card) {
    const slug = params.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const frozenColors = Object.freeze([...params.colors]) as ManaColor[];
    const frozenKeywords = Object.freeze([...kwList]) as string[];
    const frozenProduced = isTreasure
      ? (Object.freeze(['W', 'U', 'B', 'R', 'G']) as ManaColor[])
      : undefined;
    card = Object.freeze({
      id: `token-${slug}`,
      oracleId: `token-${slug}`,
      name: params.name,
      manaCost: '',
      cmc: 0,
      typeLine,
      oracleText: resolvedOracleText,
      colors: frozenColors,
      colorIdentity: frozenColors,
      keywords: frozenKeywords,
      power: isCreatureToken ? String(params.power) : undefined,
      toughness: isCreatureToken ? String(params.toughness) : undefined,
      legalities: Object.freeze({ commander: 'legal' }),
      set: 'tok',
      collectorNumber: '0',
      layout: 'token',
      producedMana: frozenProduced,
    });
    if (tokenCardDataCache.size > 4096) tokenCardDataCache.clear();
    tokenCardDataCache.set(cacheKey, card);
  }

  return {
    instanceId: params.instanceId,
    card,
    ownerId: params.controllerId,
    controllerId: params.controllerId,
    zone: 'battlefield',
    tapped: Boolean(params.tapped),
    summoningSick: isCreatureToken,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: true,
    automationTier: 'compiled',
    grantedKeywords: [],
    enteredBattlefieldTurn: params.turnNumber,
  };
}

// ============================================================================
// Pure Modal Spell Parsing Helpers (CR 700.2 — shared cleanly across engine)
// ============================================================================

export interface ModalMode {
  index: number;
  text: string;
}

export interface ModalSpellSpec {
  header: string;
  minSelections: number;
  maxSelections: number;
  allowDuplicates: boolean;
  modes: ModalMode[];
}

const MODAL_WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

function parseModalWordOrInt(raw: string): number {
  const clean = raw.trim().toLowerCase();
  if (MODAL_WORD_NUMBERS[clean] !== undefined) return MODAL_WORD_NUMBERS[clean];
  const n = parseInt(clean, 10);
  return Number.isFinite(n) && n >= 0 ? n : 1;
}

/**
 * Parse modal spell instructions ("Choose one —", "Choose two —", "Choose one or more —",
 * "Choose up to two —", "Choose one or both —", etc.) and bullet mode lines (`• ...`).
 */
export function parseModalChoices(oracleText: string, cardTypeLine?: string): ModalSpellSpec | null {
  if (!oracleText || !oracleText.trim()) return null;

  if (cardTypeLine !== undefined) {
    const frontTypeLine = cardTypeLine.split(' // ')[0].toLowerCase();
    if (!/\binstant\b|\bsorcery\b/.test(frontTypeLine)) {
      return null;
    }
  }

  const lines = oracleText.split(/\r?\n/);
  const allowDuplicates = /you may choose the same mode more than once/i.test(oracleText);

  const headerRegex =
    /choose\s+(one or more|one or both|one or two|up to\s+(?:one|two|three|four|five|\d+)|one|two|three|four|five|\d+)(?:\s+that hasn't been chosen)?(?:\.\s*you may choose the same mode more than once\.?(?:\s*(?:—|\u2014|\u2013|--|-))?|\s*(?:—|\u2014|\u2013|--|-))/i;

  let headerLineIndex = -1;
  let headerMatch: RegExpMatchArray | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(headerRegex);
    if (m) {
      if (cardTypeLine !== undefined) {
        const beforeChoose = line.slice(0, m.index ?? 0).trim();
        if (beforeChoose.includes(':') || /^(?:when|whenever|at\s+the\s+beginning)\b/i.test(beforeChoose)) {
          continue;
        }
      }
      headerLineIndex = i;
      headerMatch = m;
      break;
    }
  }

  if (headerLineIndex === -1 || !headerMatch) return null;

  const modes: ModalMode[] = [];
  for (let i = headerLineIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (modes.length > 0) break;
      continue;
    }
    const bulletMatch = trimmed.match(/^(?:\u2022|•|\*|-)\s+(.+)$/);
    if (bulletMatch) {
      modes.push({ index: modes.length, text: bulletMatch[1].trim() });
    } else if (modes.length > 0) {
      break;
    }
  }

  if (modes.length < 2) return null;

  const phrase = headerMatch[1].trim().toLowerCase();
  let minSelections = 1;
  let maxSelections = 1;

  if (phrase === 'one or more') {
    minSelections = 1;
    maxSelections = modes.length;
  } else if (phrase === 'one or both' || phrase === 'one or two') {
    minSelections = 1;
    maxSelections = Math.min(2, modes.length);
  } else if (phrase.startsWith('up to')) {
    const n = parseModalWordOrInt(phrase.replace(/^up to\s+/, ''));
    minSelections = 0;
    maxSelections = Math.min(Math.max(1, n), modes.length);
  } else {
    const n = parseModalWordOrInt(phrase);
    minSelections = Math.min(Math.max(1, n), modes.length);
    maxSelections = allowDuplicates ? Math.max(1, n) : minSelections;
  }

  return {
    header: headerMatch[0].trim(),
    minSelections,
    maxSelections,
    allowDuplicates,
    modes,
  };
}

/**
 * Return the selected mode clauses for `chosenModes` in printed card order (CR 700.2 / 608.2c).
 * Deduplicates repeated indices unless the card explicitly allows choosing the same mode more than once.
 */
export function getSelectedModeClauses(oracleText: string, chosenModes: number[]): string[] {
  const spec = parseModalChoices(oracleText);
  if (!spec || chosenModes.length === 0) return [];

  const valid = chosenModes.filter(
    (idx) => Number.isInteger(idx) && idx >= 0 && idx < spec.modes.length
  );

  const normalized = spec.allowDuplicates ? [...valid] : Array.from(new Set(valid));
  normalized.sort((a, b) => a - b);

  // CR 702.42a Entwine: when all modes are chosen on an Entwine spell, keep every mode
  const isEntwineAll =
    /(?:^|\n)\s*entwine\b/im.test(oracleText.replace(/\([^)]*\)/g, '')) &&
    normalized.length === spec.modes.length;
  const capped = normalized.slice(0, isEntwineAll ? spec.modes.length : spec.maxSelections);
  return capped.map((idx) => spec.modes[idx].text);
}
