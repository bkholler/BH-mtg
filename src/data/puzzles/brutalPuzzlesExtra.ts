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
    theme: 'Reanimate SBA Suicide Trap + Teysa Karlov + Self-Targeted Murder & Infernal Grasp',
    summary:
      'You teeter at 4 life while two opponents sit comfortably at 24 behind towering blockers. Your graveyard holds immense power, yet one misstep on life total or sequencing ends your turn cold.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Casting Reanimate at 4 life is instant suicide! Use Animate Dead on Kokusho FIRST, cast Teysa Karlov BEFORE destroying YOUR OWN Kokusho with Murder so you surge to 26 life, THEN safely Reanimate Kokusho and destroy ONLY Kokusho with Infernal Grasp (never Languish, which kills Teysa while leaving Kokusho alive at 0/1!).',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}) and tap Sol Ring (+{C}{C}), then cast Animate Dead ({1}{B}) targeting Kokusho, the Evening Star—never Reanimate first, since losing 6 life at 4 life kills you immediately via State-Based Actions! Next cast Teysa Karlov ({2}{W}{B}) while Kokusho is already on board, then cast Murder ({1}{B}{B}) targeting YOUR OWN Kokusho: Teysa doubles both Kokusho (-10 each, +20 life) and Bastion of Remembrance (-2 each, +2 life), vaulting you to 26 life while dropping both opponents to 12. Now safely cast Reanimate ({B}) on Kokusho (26 -> 20 life) and cast Infernal Grasp ({1}{B}, 20 -> 18 life) targeting YOUR OWN Kokusho—skipping Languish (which kills 2/4 Teysa while leaving 4/5 animated Kokusho alive at 0/1!) and Swords to Plowshares (which exiles for 0 death triggers!). With Teysa still on the battlefield, Kokusho (-10 each) and Bastion (-2 each) deal exact 12 lethal to both seats.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 4,
      cards: [
        ...lands('Swamp', 7, 'p1_swp'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'graveyard' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_teysa', cardName: 'Teysa Karlov', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_grasp', cardName: 'Infernal Grasp', zone: 'hand' },
        { id: 'p1_languish', cardName: 'Languish', zone: 'hand' },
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
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' }, // +CC
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Animate Dead
      pass(), // resolve Animate Dead ETB -> Kokusho enters
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
      pass(), // resolve Teysa Karlov
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_murder', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // Murder destroys own Kokusho -> 2x Kokusho + 2x Bastion on stack
      pass(), pass(), pass(), pass(), // resolve all 4 triggers (opps 24 -> 12, P1 4 -> 26)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Reanimate -> Kokusho enters, P1 loses 6 life (26 -> 20)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grasp', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // Infernal Grasp kills own Kokusho (P1: 20 -> 18) while Teysa lives!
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
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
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
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_karmic' }],
      },
      pass(), pass(), // sac Karmic Guide -> Bastion (-1 -> 22)
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(), // sac Kokusho -> Kokusho (-5) + Bastion (-1) -> 16
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), pass(), // sac Gary -> Bastion (-1 -> 15)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Reanimate Gary -> 2 Gary ETBs (-6 -> 9)
      pass(), pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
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
    title: 'Ten Offerings',
    difficulty: 'brutal',
    theme: 'Skullclamp Dig + Parallel Lives + Chatterfang + Mayhem Devil + Bolas’s Citadel',
    summary:
      'Three opponents tower at 31, 21, and 21 life behind massive defenders. Your board holds barely three tiny tokens—dig carefully without starving your own mana or sacrifice count.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Equip Skullclamp to ONLY ONE Goblin token to draw the two missing combo cards (clamping a second token burns your exact mana budget for Bolas’s Citadel!). Cast Dark Ritual, Parallel Lives, Chatterfang, Mayhem Devil, Krenko’s Command, and Bolas’s Citadel, then sacrifice all ten creature tokens.',
    explanation:
      'Equip Skullclamp ({1}) to your first Goblin token ONLY (clamping a second Goblin wastes 1 mana out of your exact 19-mana budget, leaving you unable to cast Bolas’s Citadel alongside the full engine!). Its death triggers Zulaport Cutthroat (-1 each -> 30, 20, 20) and Skullclamp (drawing Krenko’s Command and Mayhem Devil). Cast Dark Ritual (+{B}{B}{B}), tap Sol Ring and Mana Vault, and deploy Parallel Lives ({3}{G}), Chatterfang ({2}{G}), and Mayhem Devil ({1}{B}{R}) FIRST, then cast Krenko’s Command ({1}{R})—generating 4 Goblins + 4 Squirrels to join your two surviving Goblins for exact 10 creature tokens! Finally cast Bolas’s Citadel ({3}{B}{B}{B}) from hand and activate it sacrificing all 10 creature tokens: 10 Citadel drain + 10 Zulaport triggers eliminate both 21-life seats, while 10 Mayhem Devil sacrifice triggers finish the 31-life Table Boss!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Swamp', 7, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_clamp', cardName: 'Skullclamp', zone: 'battlefield' },
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'hand' },
        { id: 'p1_chatter', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'library' },
        { id: 'p1_devil', cardName: 'Mayhem Devil', zone: 'library' },
        { id: 'p1_lib_1', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_3', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_4', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_5', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_6', cardName: 'Swamp', zone: 'library' },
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
        life: 21,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 21,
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
      pass(), pass(), // Zulaport (-1 each -> 30, 20, 20), Skullclamp (draw Krenko's Command + Mayhem Devil)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +BBB (exact 18 mana remaining!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plives' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // 4 Goblins + 4 Squirrels + tok_2 + tok_3 = 10 creature tokens!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_citadel' },
      pass(), // Bolas's Citadel resolves from hand!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_citadel', effectId: 't5_bolas_citadel_drain' },
      pass(), // Citadel resolves -> 10 creature tokens sacrificed!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 8,
  },

  {
    id: 'brutal-22',
    title: 'Echoes of the Evening Star',
    difficulty: 'brutal',
    theme: 'Doubling Season + Parallel Lives + Teysa Karlov + Twinflame Legend-Rule Explosion',
    summary:
      'All three Commander opponents still sit at a full 40 starting life behind formidable walls. You control only a single legendary Dragon—find a way to wipe the entire pod from 40 to 0 in one stroke.',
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
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Island', 1, 'p1_isl'),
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
    title: 'Five Lands, Thirty Life',
    difficulty: 'brutal',
    theme: 'Parallel Lives + Pitiless Plunderer Self-Burn Treasures + X=4 Meathook Full-Board Sweep',
    summary:
      'Three opponents cling to 30 life behind impenetrable blockers while your lands produce barely five mana.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Dark Ritual and Bastion of Remembrance FIRST (Parallel Lives doubles its Soldier token to two!). Then burn YOUR OWN two Goblin tokens with Shock and Lightning Bolt so Pitiless Plunderer + Parallel Lives mint FOUR Treasures—giving you exact 6 mana for The Meathook Massacre at X=4 to wipe all six remaining creatures (including 1/4 Pitiless Plunderer!) simultaneously!',
    explanation:
      'Casting The Meathook Massacre at X=1, X=2, or X=3—or casting Damnation—leaves your higher-toughness bodies alive (or loses Meathook’s death triggers) and falls short of 30 across the pod. Instead: (1) Tap Swamp #1 for Dark Ritual (+{B}{B}{B}) and cast Bastion of Remembrance ({2}{B}) FIRST—Parallel Lives doubles its ETB token into two 1/1 Human Soldiers while adding a third creature-death drainer alongside Zulaport Cutthroat and Cruel Celebrant! (2) Tap Mountain #1 to Shock YOUR OWN Goblin #1 (-3 each -> 27; Pitiless Plunderer + Parallel Lives create 2 Treasures!) and tap Mountain #2 to Lightning Bolt YOUR OWN Goblin #2 (-3 each -> 24; 2 more Treasures!). (3) Tap your final two Swamps and crack all four Treasures (= exact 6 mana) to cast The Meathook Massacre at X=4 ({4}{B}{B}): all six remaining creatures (2 Soldiers, Zulaport, 1/2 Cruel Celebrant, 2/3 Vampire Nighthawk, and 1/4 Pitiless Plunderer) die simultaneously for 6 × 4 = exact 24 lethal to all three 30-life seats!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'battlefield' },
        { id: 'p1_plunderer', cardName: 'Pitiless Plunderer', zone: 'battlefield' },
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_celebrant', cardName: 'Cruel Celebrant', zone: 'battlefield' },
        { id: 'p1_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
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
        life: 30,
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
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +BBB
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bastion' },
      pass(), // resolves -> ETB creates 2 Human Soldiers via Parallel Lives!
      pass(), // resolve ETB
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'card', instanceId: 'p1_tok_1' }] },
      pass(), pass(), pass(), pass(), pass(), // Shock kills tok_1 -> Zulaport, Celebrant, Bastion (-3 -> 27), Plunderer (+2 Treasures)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p1_tok_2' }] },
      pass(), pass(), pass(), pass(), pass(), // Bolt kills tok_2 -> Zulaport, Celebrant, Bastion (-3 -> 24), Plunderer (+2 Treasures)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_35_7_43_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_35_7_44_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_56_7_44_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_56_7_45_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 4 },
      pass(), // Meathook resolves -> ETB -4/-4
      pass(), // -4/-4 wipes all 6 remaining creatures simultaneously!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 6,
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
    title: 'Rewriting the Terrain',
    difficulty: 'brutal',
    theme: 'CR 613.8 Blood Moon vs. Glacial Chasm & Urborg/Cabal Coffers',
    summary:
      'Table Boss hides at 13 life behind an icy land that prevents all damage, while a rival waits at 13 behind a towering blocker. Every single land you control is nonbasic—sequence your mana before changing the board.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Glacial Chasm prevents all combat and spell damage—and none of your removal hits lands! Activate Cabal Coffers (using Ancient Tomb) and cast your +3/+3 green pump BEFORE casting Blood Moon: Blood Moon shuts off Glacial Chasm AND converts your own untapped Urborg and Blood Crypt into Mountains for double red!',
    explanation:
      'Under CR 613.8, Blood Moon always overrides Urborg, Tomb of Yawgmoth and strips Cabal Coffers as soon as it resolves. Tap Ancient Tomb (+{C}{C}, -2 life) FIRST to activate Cabal Coffers (+6 {B} while Urborg makes all 6 nonbasic lands Swamps!). Next tap Stomping Ground for {G} to cast Giant Growth on Gigantosaurus (10/10 -> 13/13; Rancor gives only +2/+0 and leaves both seats at 1 life!). Tap Steam Vents for {R} plus {B}{B} from your pool to cast Blood Moon ({2}{R}): Blood Moon turns Table Boss’s Glacial Chasm into a basic Mountain (removing its damage-prevention shield!) AND turns your remaining untapped Urborg and Blood Crypt into Mountains producing {R}{R}! Spend {R}{R} plus {B}{B}{B} on Chandra’s Ignition targeting 13/13 Gigantosaurus for exact 13 unprevented lethal to BOTH opponents!',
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
        { id: 'p1_crypt', cardName: 'Blood Crypt', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_moon', cardName: 'Blood Moon', zone: 'hand' },
        { id: 'p1_lantern', cardName: 'Chromatic Lantern', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_rancor', cardName: 'Rancor', zone: 'hand' },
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
      pass(), // Blood Moon resolves -> Glacial Chasm loses damage prevention; Urborg & Crypt become Mountains!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_urborg', color: 'R' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_crypt', color: 'R' },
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
        { id: 'p1_dreams', cardName: 'Underworld Dreams', zone: 'battlefield' },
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
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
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
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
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
    title: 'Frozen Ice, Endless Poison',
    difficulty: 'brutal',
    theme: 'Exploiting Opponent’s Indestructible Solemnity via CR 603.8 Dark Depths + Pump + Chandra’s Ignition',
    summary:
      'Both opponents sit at 9 poison counters and 23 life—yet an indestructible white enchantment stops every counter you try to place on players or permanents alike.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Every poison and proliferate spell in your hand is completely blanked by Solemnity, and Avacyn makes Solemnity indestructible! Instead, exploit YOUR OPPONENT’S Solemnity by playing Dark Depths for an instant 20/20 Marit Lage, pump it to 23 power for one green mana, and cast Chandra’s Ignition.',
    explanation:
      'Prologue to Phyresis, Contentious Plan, and Walking Ballista are all completely neutralized by Solemnity ("Players can’t get counters. Counters can’t be put on artifacts, creatures, enchantments, or lands"), and Nature’s Claim cannot destroy Solemnity while Avacyn grants it Indestructible. Instead, play Dark Depths as your land for turn! Under your opponent’s Solemnity, Dark Depths enters with ZERO ice counters—immediately firing its CR 603.8 state trigger to sacrifice itself and create a 20/20 Flying Indestructible Marit Lage token! Next cast Giant Growth ({G}) on Marit Lage (+3/+3 -> 23/23; Rancor gives only +2/+0 leaving both seats at 1 life, and Titanic Growth leaves you 1 mana short!), then cast Chandra’s Ignition ({3}{R}{R}) targeting Marit Lage to deal exact 23 lethal to both opponents simultaneously!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Island', 2, 'p1_isl'),
        { id: 'p1_bastion_land', cardName: "Karn's Bastion", zone: 'battlefield', tapped: true },
        { id: 'p1_depths', cardName: 'Dark Depths', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_cplan', cardName: 'Contentious Plan', zone: 'hand' },
        { id: 'p1_ballista', cardName: 'Walking Ballista', zone: 'hand' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_rancor', cardName: 'Rancor', zone: 'hand' },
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
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_depths' }, // enters with 0 ice counters -> CR 603.8 state trigger creates Marit Lage!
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
        { id: 'p1_dreams', cardName: 'Underworld Dreams', zone: 'battlefield' },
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
    title: 'Every Drop of Mana',
    difficulty: 'brutal',
    theme: 'Birgi Mana Engine + High Tide + Rituals + Frantic Search + Snap + Dramatic Reversal',
    summary:
      'Two opponents wait at 24 life behind impenetrable walls while you hold zero attackers and barely four lands. Every drop of mana must align with zero waste.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Deploy Birgi, God of Storytelling FIRST so every single instant and sorcery in your chain refunds {R}! Then cast High Tide BEFORE untapping your two Islands and Mountain with Frantic Search, chain all three red rituals, bounce an opposing creature with Snap, untap your rocks with Dramatic Reversal, and fire Exsanguinate for exact X=24.',
    explanation:
      'Tap Sol Ring (+{C}{C}) and Mountain (+{R}) to deploy Birgi, God of Storytelling ({2}{R}) FIRST—its {R} refund on each of your next 7 spells nets +4 mana over skipping it! Cast High Tide ({U} via Island #1, Birgi +{R}), tap Island #2 (+{U}{U}) and spend {U}{U}{R} on Frantic Search (Birgi +{R}, untapping both Islands and Mountain!). Tap both High Tide Islands (+4 {U}) and Mountain (+{R}), then chain Pyretic Ritual ({1}{R} -> +3 {R} + Birgi {R}), Desperate Ritual (+3 {R} + Birgi {R}), and Seething Song (+5 {R} + Birgi {R}) for 9 {R}. Cast Snap ({1}{U}, Birgi +{R}) bouncing Elder Gargaroth to untap both High Tide Islands (+4 {U}), tap Mana Vault (+3 {C}) and Arcane Signet (+{B}), then cast Dramatic Reversal ({1}{U}, Birgi +{R}) untapping Sol Ring, Mana Vault, and Arcane Signet! Tap all three freshly untapped rocks plus your Swamp for exact 26 mana and fire Exsanguinate for X=24 ({24}{B}{B}) to drain both opponents to exact 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_signet', cardName: 'Arcane Signet', zone: 'battlefield' },
        { id: 'p1_birgi', cardName: 'Birgi, God of Storytelling // Harnfel, Horn of Bounty', zone: 'hand' },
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
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' }, // +2C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' }, // +1R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_birgi' },
      pass(), // Birgi resolves!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ht' },
      pass(), pass(), // Birgi +1R, High Tide resolves!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +2U
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fs' }, // pays {2}{U} (2U + 1R), untaps Isl 1, Isl 2, Mtn 1!
      pass(), pass(), // Birgi +1R, Frantic Search resolves
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' }, // +2U
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +2U
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' }, // +1R (pool: 4U + 2R)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), pass(), // Birgi +1R, Pyretic +3R (pool: 4U + 4R)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' },
      pass(), pass(), // Birgi +1R, Desperate +3R (pool: 4U + 6R)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), pass(), // Birgi +1R, Seething Song +5R (pool: 4U + 9R)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p3_gargaroth' }] },
      pass(), pass(), // Birgi +1R, Snap untaps Isl 1 & Isl 2 (pool: 3U + 9R)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' }, // +2U
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +2U (pool: 7U + 9R)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' }, // +3C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'B' }, // +1B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' },
      pass(), pass(), // Birgi +1R, Dramatic Reversal untaps Sol Ring, Vault, Signet!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' }, // +2C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' }, // +3C
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'B' }, // +1B
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' }, // +1B (total: 26 exact!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 24 },
      pass(), pass(), // Birgi +1R, Exsanguinate X=24 -> exact 0 lethal!
    ],
    maxStepsHint: 10,
  },

  {
    id: 'brutal-30',
    title: 'Order of the Storm',
    difficulty: 'brutal',
    theme: 'Grand Arbiter Tax + Exact GY=7 Cabal Ritual Threshold + Critical Storm Finisher Ordering',
    summary:
      'Two opponents stand at 10 and 6 life behind impenetrable walls while a white-blue taxer raises every spell you cast by {1}. Your graveyard sits five cards short of Threshold—every card, ritual order, and finisher target must align with zero mana to spare.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Under Grand Arbiter Augustin IV’s {1} tax, Tendrils of Agony ({3}{B}{B}) and Grapeshot ({2}{R}) cost exact 8 mana combined—so Cabal Ritual’s Threshold bonus (+5B instead of +3B) is strictly mandatory! Crack Evolving Wilds AND Lotus Petal, cast Dark Ritual, Pyretic Ritual, and Desperate Ritual BEFORE Cabal Ritual to hit exact 7 cards in graveyard, then cast Tendrils of Agony on the 10-life seat BEFORE casting Grapeshot on the 6-life seat!',
    explanation:
      'Pod Rival’s Grand Arbiter Augustin IV taxes every spell by {1}: Dark Ritual ({1}{B} -> +3B), Pyretic Ritual ({2}{R} -> +3R), Desperate Ritual ({2}{R} -> +3R), Cabal Ritual ({2}{B} -> +5B with Threshold or +3B without), Tendrils of Agony ({3}{B}{B}), and Grapeshot ({2}{R}). Without Threshold, your maximum mana after all four rituals is 6—two short of the 8 mana needed to cast both finishers! Starting with 2 cards in graveyard, crack Evolving Wilds (GY: 3; fetches a tapped Swamp), crack Lotus Petal for {B} (GY: 4), tap Swamp #1 to cast Dark Ritual (GY: 5, Storm 1; pool 3B), then tap Swamp #2 and both Mountains to cast Pyretic Ritual (GY: 6, Storm 2; pool 2B+4R) and Desperate Ritual (GY: 7 — exact Threshold!, Storm 3; pool 2B+4R). Now cast Threshold Cabal Ritual ({2}{B} -> +5B, Storm 4; pool exact 6B+2R = 8 mana!). CRITICAL FINISHER ORDER: cast Tendrils of Agony ({3}{B}{B}) FIRST targeting Table Boss at Storm 4 -> 5 copies × 2 = exact 10 lethal (leaving exact 3 mana while Pod Rival’s Grand Arbiter still taxes!); then cast Grapeshot ({2}{R}) targeting Pod Rival at Storm 5 -> 6 copies × 1 = exact 6 lethal with 0 mana remaining! Reversing them deals only 5 to Pod Rival, leaving them alive at 1 life!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Ponder', zone: 'graveyard' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_desp', cardName: 'Desperate Ritual', zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_tendrils', cardName: 'Tendrils of Agony', zone: 'hand' },
        { id: 'p1_grape', cardName: 'Grapeshot', zone: 'hand' },
        { id: 'p1_cs', cardName: 'Counterspell', zone: 'hand' },
        { id: 'p1_wrath', cardName: 'Wrath of God', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 6,
        cards: [
          { id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p3_arbiter', cardName: 'Grand Arbiter Augustin IV', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // GY=3
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // GY=4 (+1B)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' }, // pool: 2B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' }, // {1}{B} w/ Arbiter -> +3B (GY=5, Storm 1)
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' }, // pool: 4B + 2R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' }, // {2}{R} -> +3R (GY=6, Storm 2)
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' }, // {2}{R} -> +3R (GY=7 THRESHOLD!, Storm 3)
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' }, // {2}{B} -> +5B Threshold! (Storm 4; pool exact 8!)
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
      pass(), pass(), pass(), pass(), pass(), // Storm 4 -> 5 Tendrils x 2 = exact 10 lethal on P2! (Storm 5; pool exact 3!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grape', targets: [{ type: 'player', playerId: P3 }] },
      pass(), pass(), pass(), pass(), pass(), pass(), // Storm 5 -> 6 Grapeshot x 1 = exact 6 lethal on P3! (pool 0!)
    ],
    maxStepsHint: 8,
  },

  {
    id: 'brutal-31',
    title: 'Eighty Points of Grace',
    difficulty: 'brutal',
    theme: 'Helm of Awakening Discount + Rhox Faithmender + Sanguine Bond + Vito Self-Swords 80-Life Drain',
    summary:
      'Your opponent towers at 80 life behind an indestructible fortress while your mana is stretched to the exact limit. Find an exact eighty-point finish this turn.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Helm of Awakening FIRST to discount Rhox Faithmender ({2}{W}), Sanguine Bond ({2}{B}{B}), AND Titanic Growth ({G})—saving 3 mana across an exact 13-mana chain! Deploy BOTH Rhox Faithmender and Sanguine Bond BEFORE stacking all three pumps onto YOUR OWN Gigantosaurus (20/20) and exiling it with Swords to Plowshares (+40 life → 40 Vito + 40 Sanguine Bond = exact 80!).',
    explanation:
      'Without Helm of Awakening, casting Rhox Faithmender (4) + Sanguine Bond (5) + Giant Growth (1) + Titanic Growth (2) + Brute Force (1) + Swords to Plowshares (1) costs 14 mana—1 more than your 13 total mana! Tap Sol Ring (+{C}{C}) to cast Helm of Awakening ({2}) FIRST, discounting Rhox Faithmender to {2}{W}, Sanguine Bond to {2}{B}{B}, and Titanic Growth to {G} (total cost: exact 13 mana!). Deploy Rhox Faithmender and Sanguine Bond BEFORE gaining any life, pump YOUR OWN Gigantosaurus with Giant Growth (13/13), discounted Titanic Growth (17/17), and Brute Force (20/20), then exile your own 20/20 Gigantosaurus with Swords to Plowshares ({W})! Rhox Faithmender doubles 20 → 40 life gained, triggering BOTH Vito, Thorn of the Dusk Rose (-40) AND Sanguine Bond (-40) for exact 80 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 6, 'p1_swp'),
        { id: 'p1_vito', cardName: 'Vito, Thorn of the Dusk Rose', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_helm', cardName: 'Helm of Awakening', zone: 'hand' },
        { id: 'p1_faith', cardName: 'Rhox Faithmender', zone: 'hand' },
        { id: 'p1_bond', cardName: 'Sanguine Bond', zone: 'hand' },
        { id: 'p1_giant', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_titanic', cardName: 'Titanic Growth', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
        { id: 'p1_swords', cardName: 'Swords to Plowshares', zone: 'hand' },
        { id: 'p1_disenchant', cardName: 'Disenchant', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 80,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_helm' },
      pass(), // Helm resolves (-1 to all spells!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_faith' }, // costs {2}{W} with Helm!
      pass(), // Rhox Faithmender resolves (doubles lifegain!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_4' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_5' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_6' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bond' }, // costs {2}{B}{B} with Helm!
      pass(), // Sanguine Bond resolves!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Giga 13/13
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Giga 17/17 (costs {G} with Helm!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Giga 20/20
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Swords exiles 20/20 Giga -> Faithmender doubles to +40 life -> Vito + Sanguine Bond on stack!
      pass(), // Vito (-40 -> 40)
      pass(), // Sanguine Bond (-40 -> 0 EXACT LETHAL!)
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-32',
    title: 'The Mirror Gambit',
    difficulty: 'brutal',
    theme: 'Parallel Lives + Self-Counter An Offer You Can’t Refuse (4 Treasures) + Winning the Stack War',
    summary:
      'A blue control mage sits at 10 life holding two untapped Islands and live blue interaction while a rival waits at 10. You come up two mana short of lethal—and winning the stack war cleanly is the only way through.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cracking Lotus Petal gives only 1 mana (leaving you 2 mana short of X=10 Exsanguinate!). Cast Lotus Petal, HOLD PRIORITY, and counter YOUR OWN Lotus Petal with An Offer You Can’t Refuse—Parallel Lives doubles the 2 Treasures into FOUR Treasures! When the Blue Mage taps out to Counterspell your Offer, answer with Swan Song so your Offer resolves!',
    explanation:
      'Simply cracking Lotus Petal gives only 1 mana (10 total mana after winning a counterwar -> max Exsanguinate X=8, leaving both 10-life opponents at 2!). Instead, exploit Parallel Lives on your board: cast Lotus Petal ({0}) and IMMEDIATELY hold priority to cast An Offer You Can’t Refuse ({U}) targeting YOUR OWN Lotus Petal on the stack! When the Blue Control Mage taps both Islands to Counterspell your Offer, immediately answer with Swan Song ({U}) targeting their Counterspell: they receive only a 2/2 Bird (stranding Negate in hand with 0 mana!), and your Offer resolves to counter your own Lotus Petal—giving YOU FOUR Treasure tokens via Parallel Lives! Now tap Sol Ring (+2C), Mana Vault (+3C), cast Dark Ritual (+3B), crack all 4 Treasures (+4B -> exact 12 total mana!), and fire an uncontested Exsanguinate for X=10 ({10}{B}{B}) to eliminate both 10-life opponents at exact 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'hand' },
        { id: 'p1_offer', cardName: "An Offer You Can't Refuse", zone: 'hand' },
        { id: 'p1_swan', cardName: 'Swan Song', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 10,
        cards: [
          ...lands('Island', 2, 'p2_isl'),
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
          { id: 'p2_neg', cardName: 'Negate', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 10,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_offer', targets: [{ type: 'stack', stackItemId: 'stk_1_p1_petal' }] },
      pass(), // P2 taps both Islands to Counterspell our Offer! (stk_4_p2_cs)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swan', targets: [{ type: 'stack', stackItemId: 'stk_4_p2_cs' }] },
      pass(), // Swan Song counters Counterspell -> P2 gets a 2/2 Bird, 0 mana left!
      pass(), // An Offer You Can't Refuse counters our Lotus Petal -> Parallel Lives gives WE 4 Treasures!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B (pool: 5C + 3B = 8)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_10_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_11_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_12_2', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'rtok_13_6_13_3', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // pool: 5C + 3B + 4B = 12 exact!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 10 },
      pass(), // uncontested Exsanguinate X=10 -> BOTH OPPONENTS DIE AT EXACT 0!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-33',
    title: 'Devotion’s Grand Crescendo',
    difficulty: 'brutal',
    theme: 'Nyx Lotus Devotion Stacking + Snap + Dramatic Reversal Untap + Craterhoof Stampede',
    summary:
      'Three Commander opponents tower at 27, 22, and 26 life behind flying and reach walls while your board starts barely developed.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Tap your six Forests manually so Nyx Lotus stays untapped until Steel Leaf Champion and Leatherback Baloth push green devotion to 8! Tap Nyx Lotus (+8 {G}), cast Gigantosaurus (13 devotion AND 10 power!), cast Snap bouncing Avacyn (untapping Island + Forest!), THEN cast Dramatic Reversal to untap Nyx Lotus (+13 {G}) for Craterhoof Behemoth + Overwhelming Stampede!',
    explanation:
      'Tap your six Forests to cast Steel Leaf Champion ({G}{G}{G}) and Leatherback Baloth ({G}{G}{G}) FIRST—vaulting green devotion from 2 to 8 while keeping Nyx Lotus untapped! Tap Nyx Lotus for +8 {G}, spend {G}{G}{G}{G}{G} on Gigantosaurus (surging green devotion to 13 AND setting greatest power to 10!), then cast Snap ({1}{U}) bouncing Avacyn (clearing Table Boss’s blocker AND untapping Island and a Forest!). Cast Dramatic Reversal ({1}{U}) to untap Nyx Lotus, tap Nyx Lotus a SECOND time for +13 {G}, cast Craterhoof Behemoth ({5}{G}{G}{G}, +6/+6 and Trample across all 6 creatures, lifting Gigantosaurus to 16/16!), and finish with Overwhelming Stampede ({3}{G}{G}, +16/+16 and Trample more!). Attack with your three non-summoning-sick creatures: 27/27 Haste Trample Craterhoof at Table Boss (exact 27!), 28/28 Trample Elder Gargaroth into 6/6 Elder Gargaroth at Pod Rival (28 - 6 = exact 22!), and 28/28 First Strike Flying Trample Akroma into 2/2 Hornet Queen at Pod Schemer (28 - 2 = exact 26!)—sweeping all three seats on exact damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        { id: 'p1_lotus', cardName: 'Nyx Lotus', zone: 'battlefield' },
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Forest', 6, 'p1_for'),
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_steelleaf', cardName: 'Steel Leaf Champion', zone: 'hand' },
        { id: 'p1_baloth', cardName: 'Leatherback Baloth', zone: 'hand' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'hand' },
        { id: 'p1_dramatic', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_hoof', cardName: 'Craterhoof Behemoth', zone: 'hand' },
        { id: 'p1_stampede', cardName: 'Overwhelming Stampede', zone: 'hand' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_lib_for', cardName: 'Forest', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 27,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 22,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 26,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_3' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_steelleaf' },
      pass(), // devotion 5
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_4' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_5' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_6' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_baloth' },
      pass(), // devotion 8!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' }, // +8G!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giga' }, // -5G -> 3G left, devotion 13!
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] }, // bounces Avacyn, untaps Island + Forest!
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' }, // -1U -1G -> untaps Nyx Lotus!
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' }, // +13G!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_hoof' },
      pass(), // Craterhoof enters -> +6/+6 Trample!
      pass(), // resolve Craterhoof ETB!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stampede' },
      pass(), // Overwhelming Stampede -> +16/+16 Trample!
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
      pass(), // -> first_strike_damage (Akroma kills P4 at exact 26!)
      pass(), // -> combat_damage (Hoof kills P2 at exact 27, Gargaroth kills P3 at exact 22!)
      pass(),
    ],
    maxStepsHint: 8,
  },
];
