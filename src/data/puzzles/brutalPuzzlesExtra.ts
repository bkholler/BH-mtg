import type { GameAction, ManaColor, PuzzleCardPlacement, PuzzleDefinition } from '@/types';

const P1 = 'p1';
const P2 = 'p2';
const P3 = 'p3';
const P4 = 'p4';

const pass = (playerId = P1): GameAction => ({ type: 'PASS_PRIORITY', playerId });

function lands(cardName: string, count: number, idPrefix: string, tapped = false): PuzzleCardPlacement[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${idPrefix}_${i + 1}`,
    cardName,
    zone: 'battlefield' as const,
    tapped,
  }));
}

function creatureToken(
  id: string,
  name: string,
  power: number,
  toughness: number,
  colors: ManaColor[],
  typeLine: string,
  opts?: { keywords?: string[]; tapped?: boolean; summoningSick?: boolean }
): PuzzleCardPlacement {
  return {
    id,
    cardName: name,
    zone: 'battlefield',
    isToken: true,
    tapped: opts?.tapped ?? false,
    summoningSick: opts?.summoningSick ?? false,
    tokenData: {
      name,
      power: String(power),
      toughness: String(toughness),
      colors,
      colorIdentity: colors,
      typeLine,
      keywords: opts?.keywords ?? [],
    },
  };
}

/**
 * 16 genuinely brutal, engine-verified Commander puzzles (`brutal-18` through `brutal-33`)
 * spanning Graveyard/Sacrifice Loops, Layers/Replacements/Hatebear Lockouts,
 * and Tight Exact-Mana Storm/Ritual/Cost-Reduction Chains.
 */
export const BRUTAL_PUZZLES_EXTRA: PuzzleDefinition[] = [
  // =========================================================================
  // CATEGORY 4: GRAVEYARD, SACRIFICE & TRIGGER-ORDERING LOOPS (brutal-18 to brutal-23)
  // =========================================================================
  {
    id: 'brutal-18',
    title: 'Blood Before the Grave',
    difficulty: 'brutal',
    theme: 'Reanimate SBA Suicide Trap + Teysa Karlov + Self-Targeted Infernal Grasp',
    summary:
      'You teeter at 4 life while two opponents sit comfortably at 24 behind towering blockers. Your graveyard holds immense power, but grabbing the cheapest recursion first kills you on the spot—and sweeping the whole board loses your multiplier.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Casting Reanimate at 4 life is instant suicide! Use Animate Dead on Kokusho FIRST, cast Teysa Karlov BEFORE sacrificing Kokusho to Ashnod’s Altar so you surge to 26 life with {C}{C} floating, THEN safely Reanimate Kokusho and destroy ONLY Kokusho with Infernal Grasp so Teysa stays alive to double the lethal triggers!',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}), then Animate Dead ({1}{B}) targeting Kokusho, the Evening Star—never Reanimate first, since losing 6 life at 4 life kills you immediately via State-Based Actions! Next cast Teysa Karlov ({2}{W}{B}) while Kokusho is already on board, then sacrifice Kokusho to Ashnod’s Altar (+{C}{C}): Teysa doubles both Kokusho (-10 each, +20 life) and Bastion of Remembrance (-2 each, +2 life), vaulting you to 26 life while dropping both opponents to 12. Now safely cast Reanimate ({B}) on Kokusho (26 -> 20 life) and cast Infernal Grasp ({1}{B}, paying {C} from Altar + your last Swamp) targeting YOUR OWN Kokusho—skipping the Toxic Deluge decoy (which kills Teysa alongside Kokusho!) and Swords to Plowshares (which exiles for 0 death triggers!). With Teysa still on the battlefield, Kokusho (-10 each) and Bastion (-2 each) deal exact 12 lethal to both seats.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 4,
      cards: [
        ...lands('Swamp', 5, 'p1_swp'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'graveyard' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_teysa', cardName: 'Teysa Karlov', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_grasp', cardName: 'Infernal Grasp', zone: 'hand' },
        { id: 'p1_deluge', cardName: 'Toxic Deluge', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
        { id: 'p1_nw', cardName: "Night's Whisper", zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 24,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 24,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +BBB
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Animate Dead
      pass(), // resolve Animate Dead ETB -> Kokusho enters
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
      pass(), // resolve Teysa Karlov
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), // Altar resolves -> +CC, 2x Kokusho + 2x Bastion on stack
      pass(), pass(), pass(), pass(), // resolve all 4 triggers (opps 24 -> 12, P1 4 -> 26)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Reanimate -> Kokusho enters, P1 loses 6 life (26 -> 20)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grasp', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // Infernal Grasp kills own Kokusho while Teysa lives!
      pass(), pass(), pass(), pass(), // 2x Kokusho (-10) + 2x Bastion (-2) -> BOTH DEAD AT EXACT 0!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'brutal-19',
    title: 'Sacrifice the Indestructible',
    difficulty: 'brutal',
    theme: 'Zero-X Meathook + Mayhem Devil + Living Death Mass-Sacrifice Trigger Storm',
    summary:
      'Three opponents lock down the table at 21, 13, and 13 life under an indestructible shield. Conventional destruction bounces off harmlessly—turn every creature at the table into fuel instead.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Board wipes that destroy fail against Avacyn and miss sacrifice triggers. Chain both rituals, deploy The Meathook Massacre at X=0, Mayhem Devil, and Krenko’s Command FIRST, then cast Living Death so all 11 creatures across all four seats are sacrificed simultaneously.',
    explanation:
      'Cast Dark Ritual (+{B}{B}{B}) and Pyretic Ritual (+{R}{R}{R}) for exact 12 mana across your lands and Sol Ring. Cast The Meathook Massacre at X=0 ({B}{B}), Mayhem Devil ({1}{B}{R}), and Krenko’s Command ({1}{R}) BEFORE sweeping—skipping Damnation and Blasphemous Act decoys, which fail against Avacyn’s Indestructible and trigger zero sacrifice effects. Finally cast Living Death ({3}{B}{B}): all 4 of your creatures (Kokusho, Mayhem Devil, 2 Goblins) and all 7 opposing creatures (including Avacyn!) are sacrificed simultaneously. Kokusho (-5 each), Bastion (-4 each), and Meathook (-4 each) drain exact 13 from every seat (eliminating both 13-life rivals), while Mayhem Devil’s mass sacrifice triggers finish Table Boss!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 5, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
        { id: 'p1_devil', cardName: 'Mayhem Devil', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'hand' },
        { id: 'p1_ld', cardName: 'Living Death', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_blasp', cardName: 'Blasphemous Act', zone: 'hand' },
        { id: 'p1_grasp', cardName: 'Infernal Grasp', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 21,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 13,
        cards: [
          { id: 'p3_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
          { id: 'p3_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 13,
        cards: [
          { id: 'p4_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' },
          { id: 'p4_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 0 },
      pass(),
      pass(), // Meathook ETB X=0
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ld' },
      pass(), // Living Death sacrifices all 11 creatures!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 6,
  },

  {
    id: 'brutal-20',
    title: 'Double Echoes from the Crypt',
    difficulty: 'brutal',
    theme: 'Panharmonicon + Karmic Guide Double-Reanimation + Ashnod’s Altar Devotion Loop',
    summary:
      'Three opponents stand at 33 life each behind colossal blockers while your empty board holds only mana and a sacrifice outlet. Every entering trigger must echo twice and be recycled down to the last black pip.',
    objective: 'Win the game this turn.',
    turnNumber: 8,
    initialStep: 'precombat_main',
    hint: 'Deploy Panharmonicon BEFORE casting Karmic Guide! Karmic Guide triggers twice to pull both buried black creatures onto the battlefield (doubling devotion ETBs), then sacrifice your board to Ashnod’s Altar and loop Gray Merchant with BOTH Reanimate and Animate Dead!',
    explanation:
      'Cast Dark Ritual (+{B}{B}{B}) and tap Sol Ring (+{C}{C}) to deploy Panharmonicon ({4}) FIRST. Next cast Karmic Guide ({3}{W}{W}) using your two Plains, floating {B}, and two Swamps—leaving two Swamps untouched! Panharmonicon doubles Karmic Guide’s ETB so it returns BOTH Kokusho, the Evening Star and Gray Merchant of Asphodel (whose ETB triggers TWICE for 5 × 2 = 10 drain to all three seats!). Sacrifice Karmic Guide (-1 Bastion), Kokusho (-5 Kokusho, -1 Bastion), and Gray Merchant (-1 Bastion) to Ashnod’s Altar (+{C}×6), dropping everyone to 15. Cast Reanimate ({B}) on Gray Merchant (3 × 2 = -6 -> 9 life), sacrifice Gray Merchant to Ashnod’s Altar (-1 Bastion -> 8 life), and finish with Animate Dead ({1}{B}, paying {C} + your final Swamp) on Gray Merchant for 4 × 2 = exact 8 lethal to all three opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Swamp', 5, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'graveyard' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_panh', cardName: 'Panharmonicon', zone: 'hand' },
        { id: 'p1_karmic', cardName: 'Karmic Guide', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_victimize', cardName: 'Victimize', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 33,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 33,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 33,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_panh' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_karmic' },
      pass(), // Karmic Guide resolves -> 2 ETB triggers!
      pass(), // Trigger 1 returns Kokusho (top of GY!)
      pass(), // Trigger 2 returns Gray Merchant -> 2 Gary ETB triggers!
      pass(), pass(), // 2 Gary drains (-10 -> 23)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), // sac Karmic Guide -> Bastion (-1 -> 22)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // sac Kokusho -> Kokusho (-5) + Bastion (-1) -> 16
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), // sac Gary -> Bastion (-1 -> 15)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Reanimate Gary -> 2 Gary ETBs (-6 -> 9)
      pass(), pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), // sac Gary -> Bastion (-1 -> 8)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Animate Dead resolves -> ETB
      pass(), // Gary returns -> 2 Gary ETBs (devotion 4 x 2 = -8 -> EXACT 0 LETHAL!)
      pass(), pass(),
    ],
    maxStepsHint: 8,
  },

  {
    id: 'brutal-21',
    title: 'Ten Offerings for the Citadel',
    difficulty: 'brutal',
    theme: 'Skullclamp Dig + Parallel Lives + Chatterfang + Mayhem Devil + Bolas’s Citadel',
    summary:
      'Three opponents tower at 30, 20, and 20 life behind massive defenders. Your board holds barely two tiny tokens, nowhere near ten offerings—dig carefully without starving your own altar.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Equip Skullclamp to ONLY ONE Goblin token to draw the two missing combo cards and mint a Treasure (do NOT crack it!). Use Dark Ritual, Parallel Lives, Chatterfang, and Mayhem Devil BEFORE casting your token spell, then sacrifice ten nonland permanents to Bolas’s Citadel.',
    explanation:
      'Equip Skullclamp ({1}) to your first Goblin token only (clamping both leaves you short of 10 expendable nonlands!). Its death triggers Zulaport Cutthroat (-1 each -> 29, 19, 19), Pitiless Plunderer (1 Treasure—save it as your 10th sacrifice!), and Skullclamp (drawing Krenko’s Command and Mayhem Devil). Cast Dark Ritual (+{B}{B}{B}), tap Sol Ring, and deploy Parallel Lives ({3}{G}), Chatterfang ({2}{G}), and Mayhem Devil ({1}{B}{R}) FIRST, then cast Krenko’s Command ({1}{R})—generating 4 Goblins + 4 Squirrels to join your surviving Goblin and Treasure for exact 10 expendable tokens (keeping Zulaport and Mayhem Devil alive!). Activate Bolas’s Citadel sacrificing all 10 tokens: 10 Citadel drain + 9 Zulaport triggers kill both 20-life seats, while 10 Mayhem Devil sacrifice triggers finish the 30-life Boss!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 4, 'p1_for'),
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_clamp', cardName: 'Skullclamp', zone: 'battlefield' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_plunderer', cardName: 'Pitiless Plunderer', zone: 'battlefield' },
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'hand' },
        { id: 'p1_chatter', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'library' },
        { id: 'p1_devil', cardName: 'Mayhem Devil', zone: 'library' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 30,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 20,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 20,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_clamp',
        effectId: 'skullclamp_equip',
        targets: [{ type: 'card', instanceId: 'p1_tok_1' }],
      },
      pass(), // equip resolves -> tok_1 dies!
      pass(), pass(), pass(), // Zulaport (-1 each), Plunderer (Treasure), Skullclamp (draw Krenko's Command + Mayhem Devil)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +BBB (exact 13 mana total!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plives' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // 4 Goblins + 4 Squirrels + tok_2 + Treasure = 10 tokens!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_citadel', effectId: 't5_bolas_citadel_drain' },
      pass(), // Citadel resolves -> 10 tokens sacrificed!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-22',
    title: 'Echoes of the Evening Star',
    difficulty: 'brutal',
    theme: 'Doubling Season + Parallel Lives + Teysa Karlov + Twinflame Legend-Rule Explosion',
    summary:
      'All three Commander opponents still sit at a full 40 starting life behind formidable walls. You control only a single legendary Dragon—exploit the Legend Rule itself to wipe the entire pod from 40 to 0 in one stroke.',
    objective: 'Win the game this turn.',
    turnNumber: 8,
    initialStep: 'precombat_main',
    hint: 'Spark Double is a decoy—it makes a NONLEGENDARY copy that never triggers the Legend Rule! Deploy BOTH Doubling Season and Teysa Karlov BEFORE casting Twinflame on your own Kokusho, the Evening Star: Parallel Lives + Doubling Season turn one copy into four legendary tokens, and the Legend Rule sends four straight to the graveyard with doubled death triggers!',
    explanation:
      'Cast Dark Ritual (+{B}{B}{B}) and tap Sol Ring for exact 11 mana. Deploy Doubling Season ({4}{G}) and Teysa Karlov ({2}{W}{B}) FIRST—skipping Spark Double (nonlegendary copies do NOT die to the Legend Rule!) and Murder/Damnation decoys. Now cast Twinflame ({1}{R}) targeting YOUR OWN Kokusho, the Evening Star! Parallel Lives and Doubling Season multiply the single token copy into FOUR legendary Kokusho tokens (5 total on board!). Under CR 704.5j (Legend Rule), State-Based Actions immediately send four of the five legendary Kokushos to the graveyard simultaneously, and Teysa Karlov doubles every single death trigger: 4 × 2 × 5 = exact 40 life drained from all three 40-life opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_dseason', cardName: 'Doubling Season', zone: 'hand' },
        { id: 'p1_teysa', cardName: 'Teysa Karlov', zone: 'hand' },
        { id: 'p1_twinflame', cardName: 'Twinflame', zone: 'hand' },
        { id: 'p1_spark', cardName: 'Spark Double', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 40,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 40,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dseason' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_twinflame', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // 4 Legendary Kokusho tokens enter -> Legend Rule kills 4 -> 8 Kokusho triggers = 40 exact!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-23',
    title: 'Gears of the Marionette',
    difficulty: 'brutal',
    theme: 'Marionette Apprentice + Pitiless Plunderer + Chatterfang + Ashnod’s Altar + Meathook Sweep',
    summary:
      'Three opponents cling to 24 life behind impenetrable blockers while your lands produce barely four mana. Sequence your aristocrat engine, sacrifices, and sweeper down to the last life point.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Tap Forest and one Swamp to cast Marionette Apprentice BEFORE sacrificing any tokens—leaving two Swamps open for The Meathook Massacre! Sacrificing both Goblins mints Treasures AND Squirrels; then sweep your entire board at X=3 to trigger Zulaport, Marionette, and Meathook simultaneously.',
    explanation:
      'Tap Forest and one Swamp to cast Marionette Apprentice ({1}{B}) FIRST—leaving two Swamps untapped for The Meathook Massacre! Chatterfang pairs its 1/1 Servo with a 1/1 Squirrel. Sacrifice both Goblin tokens to Ashnod’s Altar (+{C}{C}{C}{C}), draining 4 each via Marionette Apprentice and Zulaport Cutthroat while Pitiless Plunderer + Chatterfang mint 2 Treasures and 2 more Squirrels! Finally spend {C}{C}{C} and both remaining Swamps on The Meathook Massacre at X=3, wiping all 7 remaining creatures (Servo, 3 Squirrels, Zulaport, Chatterfang, Marionette) simultaneously: Zulaport (-7), Marionette (-6 for other creatures), and Meathook (-7) drain exact 20 more for a 24-life full-pod wipe!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Forest', 1, 'p1_for'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_plunderer', cardName: 'Pitiless Plunderer', zone: 'battlefield' },
        { id: 'p1_chatter', cardName: 'Chatterfang, Squirrel General', zone: 'battlefield' },
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_marionette', cardName: 'Marionette Apprentice', zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_nw', cardName: "Night's Whisper", zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 24,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 24,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 24,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_marionette' },
      pass(), // resolves -> ETB creates Servo + Squirrel!
      pass(), // resolve ETB
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), pass(), // sac tok_1 (+2C) -> Zulaport (-1), Marionette (-1), Plunderer (Treasure + Squirrel)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), pass(), // sac tok_2 (+2C) -> Zulaport (-1), Marionette (-1), Plunderer (Treasure + Squirrel)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 3 },
      pass(), // Meathook resolves -> ETB -3/-3
      pass(), // -3/-3 wipes Servo, 3 Squirrels, Zulaport, Chatterfang, Marionette!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 4,
  },

  // =========================================================================
  // CATEGORY 5: LAYERS, REPLACEMENTS & HATEBEAR LOCKOUTS (brutal-24 to brutal-28)
  // =========================================================================
  {
    id: 'brutal-24',
    title: 'Veil Over the Emperion',
    difficulty: 'brutal',
    theme: 'CR 613 Layer 6 Dress Down Lock-Breaker + Timestamp Heroic Intervention + Wrath',
    summary:
      'Your opponent sits at 12 life behind an indestructible fortress whose hexproof golem prevents their life total from changing at all while a white Praetor shrinks your attackers.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Targeted removal cannot touch hexproof Platinum Emperion, and Wrath of God alone bounces off Avacyn’s Indestructible. Cast Dress Down to strip all creature abilities simultaneously (Emperion, Avacyn, and Elesh Norn!), protect your attackers with Heroic Intervention, and cast Wrath of God—making sure both Plains remain untapped!',
    explanation:
      'Platinum Emperion wears Swiftfoot Boots (Hexproof) so Swords to Plowshares and Murder cannot target it, Avacyn makes the opposing board Indestructible, and Elesh Norn shrinks your team by -2/-2. Tap your two Islands to cast Dress Down ({1}{U}): in CR 613 Layer 6, every creature loses all abilities—blanking Emperion’s life lock, Avacyn’s Indestructible grant, and Elesh Norn’s -2/-2 static debuff all at once! Next tap your two Forests to cast Heroic Intervention ({1}{G}) so your board survives, then tap your remaining lands for Wrath of God ({2}{W}{W}): Avacyn, Elesh Norn, and Platinum Emperion all die while your full-size 6/6 attackers survive and swing for exact 12 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_dress', cardName: 'Dress Down', zone: 'hand' },
        { id: 'p1_heroic', cardName: 'Heroic Intervention', zone: 'hand' },
        { id: 'p1_wrath', cardName: 'Wrath of God', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_emperion', cardName: 'Platinum Emperion', zone: 'battlefield' },
          { id: 'p2_boots', cardName: 'Swiftfoot Boots', zone: 'battlefield', attachedToId: 'p2_emperion' },
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_norn', cardName: 'Elesh Norn, Grand Cenobite', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dress' },
      pass(), // Dress Down resolves -> ETB draw trigger
      pass(), // resolve draw
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_heroic' },
      pass(), // Heroic Intervention grants Indestructible AFTER Dress Down
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_wrath' },
      pass(), // Wrath wipes Avacyn, Elesh Norn, Platinum Emperion while P1's board survives!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_gargaroth', defendingPlayerId: P2 },
          { attackerId: 'p1_akroma', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat damage -> exact 12 lethal!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-25',
    title: 'Blood Beneath the Glacier',
    difficulty: 'brutal',
    theme: 'CR 613.8 Blood Moon vs. Glacial Chasm & Urborg/Cabal Coffers',
    summary:
      'Table Boss hides at 13 life behind an icy land that prevents all damage, while a rival waits at 13 behind a towering blocker. Every single land you control is nonbasic—sequence your mana before rewriting the terrain.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Glacial Chasm prevents all combat and spell damage—and none of your removal hits lands! Activate Cabal Coffers (using Ancient Tomb) and cast your +3/+3 green pump BEFORE casting Blood Moon: Blood Moon shuts off Glacial Chasm AND converts your own untapped Urborg and Breeding Pool into Mountains for double red!',
    explanation:
      'Under CR 613.8, Blood Moon always overrides Urborg, Tomb of Yawgmoth and strips Cabal Coffers as soon as it resolves. Tap Ancient Tomb (+{C}{C}, -2 life) FIRST to activate Cabal Coffers (+6 {B} while Urborg makes all 6 nonbasic lands Swamps!). Next tap Stomping Ground for {G} to cast Giant Growth on Gigantosaurus (10/10 -> 13/13; Might of Old Krosa leaves both seats at 1 life!). Tap Steam Vents for {R} plus {B}{B} from your pool to cast Blood Moon ({2}{R}): Blood Moon turns Table Boss’s Glacial Chasm into a basic Mountain (removing its damage-prevention shield!) AND turns your remaining untapped Urborg and Breeding Pool into Mountains producing {R}{R}! Spend {R}{R} plus {B}{B}{B} on Chandra’s Ignition targeting 13/13 Gigantosaurus for exact 13 unprevented lethal to BOTH opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        { id: 'p1_tomb', cardName: 'Ancient Tomb', zone: 'battlefield' },
        { id: 'p1_urborg', cardName: 'Urborg, Tomb of Yawgmoth', zone: 'battlefield' },
        { id: 'p1_coffers', cardName: 'Cabal Coffers', zone: 'battlefield' },
        { id: 'p1_stomping', cardName: 'Stomping Ground', zone: 'battlefield' },
        { id: 'p1_vents', cardName: 'Steam Vents', zone: 'battlefield' },
        { id: 'p1_pool', cardName: 'Breeding Pool', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_moon', cardName: 'Blood Moon', zone: 'hand' },
        { id: 'p1_lantern', cardName: 'Chromatic Lantern', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_krosa', cardName: 'Might of Old Krosa', zone: 'hand' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 13,
        cards: [
          { id: 'p2_chasm', cardName: 'Glacial Chasm', zone: 'battlefield' },
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 13,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' }, // +CC, -2 life
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' }, // pays CC, adds 6B!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_stomping', color: 'G' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Gigantosaurus -> 13/13!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_moon' },
      pass(), // Blood Moon resolves -> Glacial Chasm loses damage prevention; Urborg & Pool become Mountains!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_urborg', color: 'R' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pool', color: 'R' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Chandra's Ignition deals exact 13 unprevented lethal to BOTH opponents!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-26',
    title: 'Silence of the Twin Locks',
    difficulty: 'brutal',
    theme: 'Shadowspear Indestructible Strip vs. Rest in Peace + Hushbringer Double-Lockout',
    summary:
      'Table Boss shields two suffocating hate pieces under an indestructible angel: nothing enters a graveyard and no creature triggers can fire. Dismantle both locks without running a single mana dry.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Anguished Unmaking is a mana trap! Tap your Plains to activate Shadowspear ({1}) FIRST to strip Indestructible from Avacyn’s board, destroy Rest in Peace with Nature’s Claim ({G}, note the +4 life!) and kill Hushbringer with Lightning Bolt ({R}), THEN unleash your ETB & graveyard chain with all three Swamps intact.',
    explanation:
      'Under Avacyn, Angel of Hope, both Rest in Peace and Hushbringer are Indestructible—so Nature’s Claim and Lightning Bolt bounce off harmlessly unless you strip Indestructible first, while Anguished Unmaking ({1}{W}{B}) only removes one piece and runs you out of mana! Tap your Plains (preserving all three Swamps!) to activate Shadowspear ({1}), cast Nature’s Claim ({G}) on Rest in Peace (Table Boss gains 4 life: 12 -> 16!), and cast Lightning Bolt ({R}) on Hushbringer. With both locks shattered, cast Entomb ({B}) for Gray Merchant of Asphodel, Reanimate ({B}) it for 7 devotion drain (16 -> 9 each), sacrifice it to Ashnod’s Altar (+{C}{C}, Bastion drains 1 -> 8 each), and cast Animate Dead ({1}{B}, paying {C} + your final Swamp) on Gray Merchant to drain 8 more—exact lethal to both seats!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_spear', cardName: 'Shadowspear', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_exq', cardName: 'Exquisite Blood', zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'library' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_entomb', cardName: 'Entomb', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_anguished', cardName: 'Anguished Unmaking', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_rip', cardName: 'Rest in Peace', zone: 'battlefield' },
          { id: 'p2_hush', cardName: 'Hushbringer', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 16,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_spear', effectId: 't5_shadowspear_strip' },
      pass(), // strip Indestructible from Avacyn, Rest in Peace, Hushbringer
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p2_rip' }] },
      pass(), // Rest in Peace destroyed! (P2 gains 4: 12 -> 16)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_hush' }] },
      pass(), // Hushbringer killed!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
      pass(), // Gray Merchant to GY
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Gary enters
      pass(), // Gary ETB (devotion 7 -> P2 16->9, P3 16->9)
      pass(), pass(), // Exquisite Blood triggers
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar (+2C) -> Bastion (-1 -> 8, 8)
      pass(), pass(), pass(), // Bastion + Exquisite Blood
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Animate Dead resolves -> ETB
      pass(), // Gary returns!
      pass(), // Gary ETB (devotion 8 -> exact 0 lethal to both!)
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-27',
    title: 'The Depths of Solemnity',
    difficulty: 'brutal',
    theme: 'Exploiting Opponent’s Indestructible Solemnity via CR 603.8 Dark Depths + Pump + Chandra’s Ignition',
    summary:
      'Both opponents sit at 9 poison counters and 23 life—yet an indestructible white enchantment stops every counter you try to place on players or permanents alike.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Every poison and proliferate spell in your hand is completely blanked by Solemnity, and Avacyn makes Solemnity indestructible! Instead, exploit YOUR OPPONENT’S Solemnity by playing Dark Depths for an instant 20/20 Marit Lage, pump it to 23 power for one green mana, and cast Chandra’s Ignition.',
    explanation:
      'Prologue to Phyresis, Contentious Plan, and Walking Ballista are all completely neutralized by Solemnity ("Players can’t get counters. Counters can’t be put on artifacts, creatures, enchantments, or lands"), and Nature’s Claim cannot destroy Solemnity while Avacyn grants it Indestructible. Instead, play Dark Depths as your land for turn! Under your opponent’s Solemnity, Dark Depths enters with ZERO ice counters—immediately triggering CR 603.8 to sacrifice itself and create a 20/20 Flying Indestructible Marit Lage token! Next cast Giant Growth ({G}) on Marit Lage (+3/+3 -> 23/23; Might of Old Krosa leaves both seats at 1 life, and Titanic Growth leaves you 1 mana short!), then cast Chandra’s Ignition ({3}{R}{R}) targeting Marit Lage to deal exact 23 lethal to both opponents simultaneously!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_bastion_land', cardName: "Karn's Bastion", zone: 'battlefield', tapped: true },
        { id: 'p1_depths', cardName: 'Dark Depths', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_cplan', cardName: 'Contentious Plan', zone: 'hand' },
        { id: 'p1_ballista', cardName: 'Walking Ballista', zone: 'hand' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_krosa', cardName: 'Might of Old Krosa', zone: 'hand' },
        { id: 'p1_titanic', cardName: 'Titanic Growth', zone: 'hand' },
        { id: 'p1_fling', cardName: 'Fling', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 23,
        poison: 9,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_solemnity', cardName: 'Solemnity', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 23,
        poison: 9,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_depths' }, // enters with 0 ice counters -> SBA creates Marit Lage!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
      pass(), // Marit Lage -> 23/23!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
      pass(), // Chandra's Ignition -> 23 to each opponent -> exact lethal!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'brutal-28',
    title: 'The Threefold Tax',
    difficulty: 'brutal',
    theme: 'Grand Arbiter + Dauthi Voidwalker + Elesh Norn MoM Exact Kill-Order & Threshold Trap',
    summary:
      'Three hatebears lock every angle of the table: every spell you cast costs {1} extra, your cards get exiled instead of hitting the graveyard, and your entering triggers are silenced.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Kill the three hatebears in the EXACT order: (1) Tap one Swamp + one Mountain to Lightning Bolt Grand Arbiter FIRST to lift the {1} tax and enable Morbid, (2) Shock Dauthi Voidwalker SECOND so your next spells actually reach your graveyard for Threshold, (3) Morbid Tragic Slip Elesh Norn, Mother of Machines THIRD to unlock ETB triggers—then Entomb, Dark Ritual, Threshold Cabal Ritual, Panharmonicon, and Reanimate!',
    explanation:
      'Sequence is everything here: (1) Tap one Swamp for the {1} tax and cast Lightning Bolt ({1}{R}) on Grand Arbiter Augustin IV (2/3) FIRST—lifting the {1} tax on all remaining spells AND enabling Morbid while keeping your second Mountain untapped. (2) Cast Shock ({R}) on Dauthi Voidwalker (3/2) SECOND—while Voidwalker lives, every spell you cast is exiled instead of entering your graveyard! (3) Now cast Morbid Tragic Slip ({B}, -13/-13) on 4/7 Elesh Norn, Mother of Machines—it hits YOUR graveyard (GY: 5) AND unlocks ETB triggers. (4) Cast Entomb ({B}) binning Gray Merchant of Asphodel (GY: 7 — Threshold!). (5) Cast Dark Ritual ({B} -> {B}{B}{B}) and Threshold Cabal Ritual ({1}{B} -> {B}{B}{B}{B}{B}) to cast Panharmonicon ({4}) and Reanimate ({B}) Gray Merchant for doubled black devotion drain (6 × 2 = exact 12 lethal to both seats!).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Swamp', 4, 'p1_swp'),
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_exq', cardName: 'Exquisite Blood', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Ponder', zone: 'graveyard' },
        { id: 'p1_gy3', cardName: 'Giant Growth', zone: 'graveyard' },
        { id: 'p1_gy4', cardName: 'Unsummon', zone: 'graveyard' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'library' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_slip', cardName: 'Tragic Slip', zone: 'hand' },
        { id: 'p1_entomb', cardName: 'Entomb', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_panh', cardName: 'Panharmonicon', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_arbiter', cardName: 'Grand Arbiter Augustin IV', zone: 'battlefield' },
          { id: 'p2_voidwalker', cardName: 'Dauthi Voidwalker', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 12,
        cards: [{ id: 'p3_mom', cardName: 'Elesh Norn, Mother of Machines', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' }, // pay Arbiter's {1} tax with Swamp, keeping Mountain #2!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_arbiter' }] },
      pass(), // Arbiter dies (Bolt exiled by Voidwalker; Morbid active, tax lifted!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'card', instanceId: 'p2_voidwalker' }] },
      pass(), // Voidwalker dies (Shock exiled, now GY is unlocked!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p3_mom' }] },
      pass(), // Morbid -13/-13 kills Elesh Norn MoM (GY=5)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
      pass(), // Gary + Entomb enter GY (GY=7 -> THRESHOLD!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B (GY=8)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' },
      pass(), // Threshold +5B!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_panh' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Gary enters -> 2 ETB triggers (devotion 6 x 2 = 12 exact lethal!)
      pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 8,
  },

  // =========================================================================
  // CATEGORY 6: TIGHT EXACT-MANA STORM, RITUAL & COST-REDUCTION CHAINS (brutal-29 to brutal-33)
  // =========================================================================
  {
    id: 'brutal-29',
    title: 'The Electromancer’s High Tide',
    difficulty: 'brutal',
    theme: 'Goblin Electromancer Cost Reduction + High Tide + Rituals + Frantic Search + Snap + Dramatic Reversal',
    summary:
      'Two opponents wait at 23 life behind impenetrable walls while you hold zero attackers and barely four lands. Every generic mana saved, every red ritual, and every untap window must align with zero waste.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Goblin Electromancer FIRST so all six instants and sorceries (Frantic Search, Pyretic Ritual, Desperate Ritual, Seething Song, Snap, and Dramatic Reversal) cost {1} less! Then cast High Tide BEFORE untapping your two Islands and Mountain, chain all three discounted red rituals, bounce an opposing creature with Snap, untap your rocks with Dramatic Reversal, and cast Exsanguinate for exact X=23.',
    explanation:
      'Deploy Goblin Electromancer ({U}{R}) FIRST—its {1} discount saves 6 total mana across your entire instant/sorcery chain (skipping it leaves you 4 mana short!). Cast High Tide ({U}) on your second Island, float {C}{C} from Sol Ring and {U} from Arcane Signet, and cast discounted Frantic Search ({1}{U}) to untap both Islands and Mountain! Tap both High Tide Islands (+4 {U}) and Mountain (+{R}), then chain discounted Pyretic Ritual ({R} -> +3 {R}), Desperate Ritual ({R} -> +3 {R}), and Seething Song ({1}{R} -> +5 {R}) for 9 {R}. Cast discounted Snap ({U}) bouncing Elder Gargaroth to untap both High Tide Islands (+4 {U}), tap Mana Vault (+3 {C}), and cast discounted Dramatic Reversal ({U}) untapping Sol Ring, Mana Vault, and Arcane Signet for +6 more mana! Tap your Swamp to reach exact 25 mana and cast Exsanguinate for X=23 ({23}{B}{B}) to drain both opponents to exact 0 with zero mana left over!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_signet', cardName: 'Arcane Signet', zone: 'battlefield' },
        { id: 'p1_electro', cardName: 'Goblin Electromancer', zone: 'hand' },
        { id: 'p1_ht', cardName: 'High Tide', zone: 'hand' },
        { id: 'p1_fs', cardName: 'Frantic Search', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_desp', cardName: 'Desperate Ritual', zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_dramatic', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_opt', cardName: 'Opt', zone: 'hand' },
        { id: 'p1_pad1', cardName: 'Plains', zone: 'hand' },
        { id: 'p1_pad2', cardName: 'Forest', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 23,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 23,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_electro' },
      pass(), // Electromancer resolves (uses Island 1 + Mountain 1)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ht' },
      pass(), // High Tide resolves (uses Island 2)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' }, // +2C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'U' }, // +1U
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fs' }, // costs {1}{U} -> leaves 1C, untaps Island 1, Island 2, Mountain 1!
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' }, // +UU
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +UU
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' }, // +R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' }, // costs {R} -> +3R
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' }, // costs {R} -> +3R (5R)
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' }, // costs {1}{R} -> uses 1C + 1R, +5R (9R!)
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p3_gargaroth' }] }, // costs {U} -> 3U left, untaps Island 1 & Island 2!
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' }, // +UU
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +UU (7U)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' }, // +3C
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' }, // costs {U} -> 6U + 9R + 3C = 18, untaps Sol + Vault + Signet!
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' }, // +2C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' }, // +3C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'B' }, // +1B
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' }, // +1B (total: 6U + 9R + 8C + 2B = 25 exact!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 23 },
      pass(),
    ],
    maxStepsHint: 10,
  },

  {
    id: 'brutal-30',
    title: 'Twin Medallions, Twin Storms',
    difficulty: 'brutal',
    theme: 'Jet & Ruby Medallions + Cabal Ritual Threshold + Critical Storm Finisher Ordering',
    summary:
      'Two opponents stand at 18 and 10 life behind impenetrable defenses. Your graveyard is three cards shy of Threshold—and casting your two finishers in the wrong order leaves one rival alive at 1 life.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Deploy BOTH Medallions first (keeping a Swamp untapped for Dark Ritual!) to discount your entire ritual chain and build Storm, fill your graveyard to 7 BEFORE casting Cabal Ritual, and cast Tendrils of Agony on the 18-life opponent BEFORE casting Grapeshot on the 10-life opponent!',
    explanation:
      'Tap both Mountains for Jet Medallion ({2}, Birgi adds {R}, Storm 1) and one Swamp plus floating {R} for Ruby Medallion ({2}, Birgi adds {R}, Storm 2)—keeping your second Swamp untapped for Dark Ritual! Now every black and red ritual costs {1} less. Crack Evolving Wilds (GY: 4), crack Lotus Petal (GY: 5), cast discounted Pyretic Ritual ({R} -> {R}{R}{R} + Birgi {R}, GY: 6, Storm 3), and cast Dark Ritual ({B} -> {B}{B}{B} + Birgi {R}, GY: 7 — Threshold unlocked!, Storm 4). Chain Threshold Cabal Ritual ({B} -> {B}{B}{B}{B}{B} + Birgi {R}, Storm 5), Desperate Ritual ({R} -> {R}{R}{R} + Birgi {R}, Storm 6), Seething Song ({1}{R} -> {R}{R}{R}{R}{R} + Birgi {R}, Storm 7), and Crash Through ({R}, Storm 8). CRITICAL FINISHER ORDER: cast Tendrils of Agony ({1}{B}{B}) FIRST targeting Table Boss at Storm 8 -> 9 copies × 2 = exact 18 lethal! Now Storm is 9, so Grapeshot ({R}) targeting Pod Rival creates 10 copies × 1 = exact 10 lethal! Reversing them deals only 9 to Pod Rival and loses!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'battlefield' },
        { id: 'p1_birgi', cardName: 'Birgi, God of Storytelling // Harnfel, Horn of Bounty', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Ponder', zone: 'graveyard' },
        { id: 'p1_gy3', cardName: 'Shock', zone: 'graveyard' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_mtn', cardName: 'Mountain', zone: 'library' },
        { id: 'p1_jet', cardName: 'Jet Medallion', zone: 'hand' },
        { id: 'p1_ruby', cardName: 'Ruby Medallion', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_desp', cardName: 'Desperate Ritual', zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_tendrils', cardName: 'Tendrils of Agony', zone: 'hand' },
        { id: 'p1_grape', cardName: 'Grapeshot', zone: 'hand' },
        { id: 'p1_sib', cardName: 'Sign in Blood', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 18,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 10,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_jet' },
      pass(), pass(), // Birgi +R, Jet resolves (Storm 1)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' }, // use 1 Swamp + 1R, saving Swamp #2!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ruby' },
      pass(), pass(), // Birgi +R, Ruby resolves (Storm 2)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // GY=4
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // GY=5
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), pass(), // Birgi +R, Pyretic +3R (GY=6, Storm 3)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), pass(), // Birgi +R, Dark Ritual +3B (GY=7 THRESHOLD!, Storm 4)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' },
      pass(), pass(), // Birgi +R, Cabal Ritual +5B (Storm 5)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' },
      pass(), pass(), // Birgi +R, Desperate Ritual +3R (Storm 6)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), pass(), // Birgi +R, Seething Song +5R (Storm 7)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), pass(), // Birgi +R, Crash Through draws (Storm 8)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // Birgi + 9 Tendrils -> P2 dead! (Storm 9)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grape', targets: [{ type: 'player', playerId: P3 }] },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // Birgi + 10 Grapeshot -> P3 dead!
    ],
    maxStepsHint: 11,
  },

  {
    id: 'brutal-31',
    title: 'Faithmender’s Razor Edge',
    difficulty: 'brutal',
    theme: 'Helm of Awakening Cost Reduction + Rhox Faithmender Lifegain Doubling + Exact 101-Life Double Reservoir',
    summary:
      'Two opponents stand untouched at 50 life each behind towering walls while you sit at 39 life. You must cross 101 life to fire twice and survive at 1 life—and destroying your own reducer too early runs you dry.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Helm of Awakening FIRST to discount Rhox Faithmender ({2}{W}) and Titanic Growth ({G})! Deploy Rhox Faithmender BEFORE any lifegain spell, stack all three pumps on YOUR OWN Gigantosaurus (20/20!) before exiling it with Swords to Plowshares (+40 life!), THEN destroy your own Helm of Awakening with Nature’s Claim (+8 life!) and cast Crash Through (+2) to hit EXACT 101 life!',
    explanation:
      'To pay 50 life TWICE into Aetherflux Reservoir and survive on 1 life, you must reach EXACT 101 life with zero wasted mana! Cast Helm of Awakening ({2}, Reservoir +1 -> 40) FIRST so Rhox Faithmender drops to {2}{W} and Titanic Growth drops to {G}. Deploy Rhox Faithmender ({2}{W}, Reservoir +1 -> 41) BEFORE gaining any life—now every lifegain event is doubled! Pump YOUR OWN Gigantosaurus with Giant Growth ({G}, +2 -> 43, 13/13), discounted Titanic Growth ({G}, +2 -> 45, 17/17), and Brute Force ({R}, +2 -> 47, 20/20), then exile your own 20/20 Gigantosaurus with Swords to Plowshares ({W}, Reservoir +2 -> 49, doubled Swords +40 -> 89 life!). Now that Helm has already discounted your spells, destroy YOUR OWN Helm of Awakening with Nature’s Claim ({G}, Reservoir +2 -> 91, doubled Claim +8 -> 99 life!) and cast Crash Through ({R}, Reservoir +2 -> EXACT 101 LIFE!). Pay 50 life twice into Aetherflux Reservoir to annihilate both 50-life opponents and survive at literally 1 life!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 39,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Swamp', 4, 'p1_swp'),
        { id: 'p1_res', cardName: 'Aetherflux Reservoir', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_helm', cardName: 'Helm of Awakening', zone: 'hand' },
        { id: 'p1_faith', cardName: 'Rhox Faithmender', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_titanic', cardName: 'Titanic Growth', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 50,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 50,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_helm' },
      pass(), pass(), // Reservoir (+1 -> 40), Helm resolves
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_4' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_faith' }, // costs {2}{W} with Helm!
      pass(), pass(), // Reservoir (+1 -> 41), Faithmender resolves
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), pass(), // Reservoir (+2 -> 43), Giga 13/13
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), pass(), // Reservoir (+2 -> 45), Giga 17/17
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), pass(), // Reservoir (+2 -> 47), Giga 20/20
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), pass(), // Reservoir (+2 -> 49), Swords (+40 -> 89!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p1_helm' }] },
      pass(), pass(), // Reservoir (+2 -> 91), Claim (+8 -> 99!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), pass(), // Reservoir (+2 -> EXACT 101!), Crash Through
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_res', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // 50 dmg -> P2 dies! (51 life left)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_res', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P3 }] },
      pass(), // 50 dmg -> P3 dies! (survives at EXACT 1 life!)
    ],
    maxStepsHint: 10,
  },

  {
    id: 'brutal-32',
    title: 'Offer Yourself to the Storm',
    difficulty: 'brutal',
    theme: 'Self-Counter An Offer You Can’t Refuse Mana Ramp + Baiting & Winning the Stack War',
    summary:
      'A blue control mage sits at 8 life holding two untapped Islands and countermagic while a rival waits at 8. You are short on mana for lethal—and answering their counterspell with the wrong spell hands them the mana to stop you.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Lotus Petal, hold priority, and target YOUR OWN Lotus Petal with An Offer You Can’t Refuse to mint two Treasures! When the Blue Mage taps out to Counterspell your Offer, answer with Swan Song (never letting them gain Treasures for Negate!)—then crack both Treasures and drain the whole table for exact 8!',
    explanation:
      'Simply cracking Lotus Petal gives only 1 mana (leaving you 1 short of X=8 Exsanguinate!). Instead, cast Lotus Petal ({0}) and IMMEDIATELY hold priority to cast An Offer You Can’t Refuse ({U}) targeting YOUR OWN Lotus Petal on the stack! When the Blue Control Mage taps both Islands to Counterspell your Offer, immediately answer with Swan Song ({U}) targeting their Counterspell: they receive only a 2/2 Bird (stranding Negate in hand with 0 mana!), and your Offer resolves to counter your own Lotus Petal—giving YOU two Treasure tokens! Now tap Sol Ring (+2C), Mana Vault (+3C), cast Dark Ritual (+3B), crack both Treasures (+2 mana -> exact 10 total mana!), and cast an uncontested Exsanguinate for X=8 to finish both 8-life opponents cleanly!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'hand' },
        { id: 'p1_offer', cardName: "An Offer You Can't Refuse", zone: 'hand' },
        { id: 'p1_swan', cardName: 'Swan Song', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_opt', cardName: 'Opt', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 8,
        cards: [
          ...lands('Island', 2, 'p2_isl'),
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
          { id: 'p2_neg', cardName: 'Negate', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 8,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_offer', targets: [{ type: 'stack', stackItemId: 'stk_1_p1_petal' }] },
      pass(), // P2 taps both Islands to Counterspell our Offer! (stk_4_p2_cs)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swan', targets: [{ type: 'stack', stackItemId: 'stk_4_p2_cs' }] },
      pass(), // Swan Song counters Counterspell -> P2 gets a 2/2 Bird, 0 mana left!
      pass(), // An Offer You Can't Refuse counters our Lotus Petal -> WE get 2 Treasures!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B (pool: 5C + 3B = 8)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_9_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_10_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // pool: 5C + 3B + 2 = 10 exact!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 8 },
      pass(), // uncontested Exsanguinate X=8 -> BOTH OPPONENTS DIE AT EXACT 0!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-33',
    title: 'Devotion’s Grand Crescendo',
    difficulty: 'brutal',
    theme: 'Nyx Lotus Devotion Stacking + Snap + Dramatic Reversal Untap + Craterhoof Stampede',
    summary:
      'Three Commander opponents tower at 31, 26, and 30 life behind flying and reach walls. Your devotional artifact sees barely four green pips—stack devotion in exact order before untapping to hit exact lethal across all three seats.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Tap your Forests and Elves manually so Nyx Lotus stays untapped until Steel Leaf Champion and Leatherback Baloth push green devotion to 10! Tap Nyx Lotus (+10 {G}), cast Gigantosaurus (15 devotion!), cast Snap bouncing Avacyn (untapping Island!), THEN cast Dramatic Reversal to untap Nyx Lotus (+15 {G}) for Finale of Devastation (Craterhoof) + Overwhelming Stampede!',
    explanation:
      'Tap your four Forests plus Llanowar Elves and Elvish Mystic to cast Steel Leaf Champion ({G}{G}{G}) and Leatherback Baloth ({G}{G}{G}) FIRST—vaulting your green devotion from 4 to 10 while keeping Nyx Lotus untapped! Tap Nyx Lotus for +10 {G}, spend {G}{G}{G}{G}{G} on Gigantosaurus (surging green devotion to 15 AND setting greatest power to 10!), then cast Snap ({1}{U}) bouncing Avacyn (clearing Table Boss’s blocker AND untapping Island!). Cast Dramatic Reversal ({1}{U}) to untap Nyx Lotus, tap Nyx Lotus a SECOND time for +15 {G}, cast Finale of Devastation for X=8 ({8}{G}{G}) putting Craterhoof Behemoth onto the battlefield (+8/+8 and Trample across all 8 creatures, lifting Gigantosaurus to 18/18!), and finish with Overwhelming Stampede (+18/+18 and Trample more!). Attack with 31/31 Craterhoof at Table Boss (exact 31!), 32/32 Trample Elder Gargaroth into 6/6 Elder Gargaroth at Pod Rival (32 - 6 = exact 26!), and 32/32 First Strike Flying Trample Akroma into 2/2 Hornet Queen at Pod Schemer (32 - 2 = exact 30!)—sweeping all three seats on exact damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        { id: 'p1_lotus', cardName: 'Nyx Lotus', zone: 'battlefield' },
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Forest', 4, 'p1_for'),
        { id: 'p1_llanowar', cardName: 'Llanowar Elves', zone: 'battlefield' },
        { id: 'p1_mystic', cardName: 'Elvish Mystic', zone: 'battlefield' },
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_steelleaf', cardName: 'Steel Leaf Champion', zone: 'hand' },
        { id: 'p1_baloth', cardName: 'Leatherback Baloth', zone: 'hand' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'hand' },
        { id: 'p1_dramatic', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_finale', cardName: 'Finale of Devastation', zone: 'hand' },
        { id: 'p1_stampede', cardName: 'Overwhelming Stampede', zone: 'hand' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_hoof', cardName: 'Craterhoof Behemoth', zone: 'library' },
        { id: 'p1_lib_for', cardName: 'Forest', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 31,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 26,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 30,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_3' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_steelleaf' },
      pass(), // devotion 7
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_4' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_llanowar' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mystic' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_baloth' },
      pass(), // devotion 10!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' }, // +10G!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giga' }, // -5G -> 5G left, devotion 15!
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] }, // bounces Avacyn, untaps Island + Forest!
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' }, // -1U -1G -> untaps Nyx Lotus + Elves!
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' }, // +15G!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_finale', xValue: 8 },
      pass(), // Craterhoof enters -> +8/+8 Trample!
      pass(), // resolve Craterhoof ETB!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stampede' },
      pass(), // Overwhelming Stampede -> +18/+18 Trample!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_hoof', defendingPlayerId: P2 },
          { attackerId: 'p1_gargaroth', defendingPlayerId: P3 },
          { attackerId: 'p1_akroma', defendingPlayerId: P4 },
        ],
      },
      pass(), // resolve Elder Gargaroth attack trigger
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Akroma kills P4 at exact 30!)
      pass(), // -> combat_damage (Hoof kills P2 at exact 31, Gargaroth kills P3 at exact 26!)
      pass(),
    ],
    maxStepsHint: 8,
  },
];
