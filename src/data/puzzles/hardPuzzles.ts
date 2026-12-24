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
 * 33 handcrafted, engine-verified Hard "Win This Turn" Commander puzzles (`hard-01` to `hard-33`).
 * Every puzzle demands tight mana sequencing, ordering discipline, real Commander combos, or
 * multi-opponent pod calculations where naive lines fall short.
 */
export const HARD_PUZZLES: PuzzleDefinition[] = [
  // =========================================================================
  // CATEGORY 1: EXACT-MANA ENGINES & STORM SEQUENCING (hard-01 to hard-05)
  // =========================================================================
  {
    id: 'hard-01',
    title: 'Tide of Unbound Mana',
    difficulty: 'hard',
    theme: 'High Tide Untap Mana Engine',
    summary: 'Two opponents cling to 11 life behind colossal walls while you hold zero attackers—supercharge your Islands with High Tide instead.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast High Tide BEFORE tapping your remaining Islands. Then chain Frantic Search and Snap to untap your supercharged Islands for an exact lethal Exsanguinate.',
    explanation:
      'Tap one Island to cast High Tide so every Island now produces {U}{U}. Tap your other two Islands ({U}{U}{U}{U}), cast Frantic Search to untap all three Islands, float {U}x6, cast Snap bouncing Elder Gargaroth to untap two Islands for {U}x4 more, then tap Sol Ring and both Swamps to cast Exsanguinate for X=11 (exact lethal to both opponents).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 3, 'p1_isl'),
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_ht', cardName: 'High Tide', zone: 'hand' },
        { id: 'p1_fs', cardName: 'Frantic Search', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_pad1', cardName: 'Plains', zone: 'hand' },
        { id: 'p1_pad2', cardName: 'Forest', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 11,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ht' },
      pass(), // resolve High Tide
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_3' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fs' },
      pass(), // resolve Frantic Search -> untaps all 3 Islands
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_3' },
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_snap',
        targets: [{ type: 'card', instanceId: 'p3_gargaroth' }],
      },
      pass(), // resolve Snap -> untaps 2 Islands
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 11 },
      pass(), // resolve Exsanguinate X=11 -> both opponents die!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-02',
    title: 'Threshold of the Coffers',
    difficulty: 'hard',
    theme: 'Threshold Cabal Ritual + Urborg Coffers',
    summary: 'Your graveyard holds only 4 cards—3 shy of Threshold—and your Cabal Coffers sees barely two Swamps.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'You need BOTH Urborg on the battlefield before activating Cabal Coffers AND 7 cards in your graveyard before casting Cabal Ritual. Sequence Evolving Wilds, Lotus Petal, and Dark Ritual first!',
    explanation:
      'Play Urborg, Tomb of Yawgmoth so every land becomes a Swamp. Crack Evolving Wilds (graveyard: 5), sacrifice Lotus Petal for {B} (graveyard: 6), and cast Dark Ritual (graveyard: 7 — Threshold unlocked!). Now Cabal Ritual adds {B}{B}{B}{B}{B} instead of {B}{B}{B}. Activate Cabal Coffers and tap your remaining lands to cast Torment of Hailfire for X=12, obliterating both opponents.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        { id: 'p1_coffers', cardName: 'Cabal Coffers', zone: 'battlefield' },
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Shock', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy3', cardName: 'Giant Growth', zone: 'graveyard' },
        { id: 'p1_gy4', cardName: 'Unsummon', zone: 'graveyard' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_pad', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_urborg', cardName: 'Urborg, Tomb of Yawgmoth', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_torment', cardName: 'Torment of Hailfire', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 33,
        cards: [{ id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 33,
        cards: [{ id: 'p3_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_urborg' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // resolve Evolving Wilds (GY=5, 6 Swamps total)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // resolve Lotus Petal (GY=6)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // resolve Dark Ritual (GY=7 -> Threshold!, pool: BBB)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' },
      pass(), // resolve Cabal Ritual (+5B)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_torment', xValue: 12 },
      pass(), // resolve Torment of Hailfire X=12 (1 perm sac + 11*3 = 33 exact lethal each!)
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-03',
    title: 'Citadel of Ten Sacrifices',
    difficulty: 'hard',
    theme: 'Chatterfang + Parallel Lives + Bolas’s Citadel',
    summary: 'Three Commander opponents sit at 20 life each behind insurmountable blockers, but Bolas’s Citadel hungers for ten offerings.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Bolas’s Citadel requires sacrificing 10 nonland permanents. Deploy BOTH Parallel Lives and Chatterfang BEFORE casting Krenko’s Command so your token count explodes to 10.',
    explanation:
      'Cast Parallel Lives ({3}{G}) and Chatterfang, Squirrel General ({2}{G}) first using 7 of your 9 mana. Then cast Krenko’s Command ({1}{R}): Chatterfang adds Squirrel tokens and Parallel Lives doubles every token into 4 Goblins + 4 Squirrels, joining your 2 existing tokens for 10 total creature tokens. Activate Bolas’s Citadel sacrificing all 10 tokens to drain 10 life from every opponent while Zulaport Cutthroat triggers 10 times for another 10 life each—wiping all 3 opponents at exact 20!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Forest', 5, 'p1_for'),
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_plives', cardName: 'Parallel Lives', zone: 'hand' },
        { id: 'p1_chatter', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 20,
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
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plives' },
      pass(), // resolve Parallel Lives
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
      pass(), // resolve Chatterfang
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // resolve Krenko's Command -> 4 Goblins + 4 Squirrels = 10 tokens total!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_citadel', effectId: 't5_bolas_citadel_drain' },
      pass(), // resolve Citadel drain -> sacrifices 10 tokens, deals 10 to each opp + stacks 10 Zulaport triggers
      pass(),
      pass(),
      pass(),
      pass(),
      pass(),
      pass(),
      pass(),
      pass(),
      pass(),
      pass(), // resolve all 10 Zulaport triggers -> all 3 opps die at 0!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-04',
    title: 'Veyran’s Ritual Storm',
    difficulty: 'hard',
    theme: 'Trigger Doubler + Birgi/Storm-Kiln Storm',
    summary: 'You hold a fistful of red rituals and Grapeshot against two sturdy opponents—order your engine pieces or run dry.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Veyran, Voice of Duality BEFORE chaining your rituals! Veyran doubles Birgi, Storm-Kiln Artist, AND Guttersnipe on every instant and sorcery.',
    explanation:
      'Cast Veyran, Voice of Duality ({1}{U}{R}) first (Birgi refunds {R}). Now every instant or sorcery triggers Guttersnipe TWICE (4 damage to each opponent), Birgi TWICE (+{R}{R}), and Storm-Kiln Artist TWICE (+2 Treasures). Chain Pyretic Ritual, Desperate Ritual, Seething Song, and Crash Through to deal 16 Guttersnipe damage to both opponents, then finish the healthier opponent with a massive Storm Grapeshot (plus 4 more Guttersnipe damage).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_birgi', cardName: 'Birgi, God of Storytelling // Harnfel, Horn of Bounty', zone: 'battlefield' },
        { id: 'p1_ska', cardName: 'Storm-Kiln Artist', zone: 'battlefield' },
        { id: 'p1_snipe', cardName: 'Guttersnipe', zone: 'battlefield' },
        { id: 'p1_veyran', cardName: 'Veyran, Voice of Duality', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_desp', cardName: 'Desperate Ritual', zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_grape', cardName: 'Grapeshot', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 25,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 20,
        cards: [{ id: 'p3_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_veyran' },
      pass(), // Birgi trigger
      pass(), // resolve Veyran
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 8 triggers + Pyretic Ritual
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 8 triggers + Desperate Ritual
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 8 triggers + Seething Song
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 8 triggers + Crash Through (16 to each!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grape', targets: [{ type: 'player', playerId: P2 }] },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // Storm + Guttersnipe wipes both!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'hard-05',
    title: 'Dramatic Elfball Crescendo',
    difficulty: 'hard',
    theme: 'Elf Mana Engine + Dramatic Reversal + Finale Craterhoof',
    summary: 'Two opponents sit behind sturdy walls at 11 and 10 life. Sequence your Elves BEFORE tapping your big mana producers and untapping with Dramatic Reversal.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Elvish Mystic and Llanowar Elves FIRST so Priest of Titania and Elvish Archdruid tap for maximum green mana—then cast Dramatic Reversal to untap both Elves and fuel Finale of Devastation (X=8 -> Craterhoof Behemoth)!',
    explanation:
      'Tap your two Forests to cast Elvish Mystic ({G}) and Llanowar Elves ({G}) BEFORE tapping your big Elf mana engines (raising your Elf count from 2 to 4!). Now tap Priest of Titania (+4 {G}) and Elvish Archdruid (+4 {G}) for 8 green mana, tap Island + 1 {G} to cast Dramatic Reversal (untapping both Priest and Archdruid with 7 {G} still floating), tap Priest of Titania (+4 {G}) again to reach 11 {G} (with Elvish Archdruid still to spare), cast Finale of Devastation for X=8 ({8}{G}{G}) to put Craterhoof Behemoth straight onto the battlefield (+6/+6 and Trample for your 6 creatures), and send 11/10 Steel Leaf Champion (unblockable by 0-power Wall of Omens) at Table Boss for exact 11 and 11/11 Trample Craterhoof at Pod Rival (over 2/1 Savannah Lions) for exact 10 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_priest', cardName: 'Priest of Titania', zone: 'battlefield' },
        { id: 'p1_arch', cardName: 'Elvish Archdruid', zone: 'battlefield' },
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_mystic', cardName: 'Elvish Mystic', zone: 'hand' },
        { id: 'p1_llano', cardName: 'Llanowar Elves', zone: 'hand' },
        { id: 'p1_drev', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_finale', cardName: 'Finale of Devastation', zone: 'hand' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
        { id: 'p1_hoof', cardName: 'Craterhoof Behemoth', zone: 'library' },
        { id: 'p1_lib_for', cardName: 'Forest', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 10,
        cards: [{ id: 'p3_lions', cardName: 'Savannah Lions', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_mystic' },
      pass(), // resolve Elvish Mystic (3 Elves)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_llano' },
      pass(), // resolve Llanowar Elves (4 Elves!)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_priest', effectId: 'ext_act:1' },
      pass(), // +4G
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_arch', effectId: 'ext_act:2' },
      pass(), // +4G (pool: 8G)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_drev' },
      pass(), // resolve Dramatic Reversal -> untaps Priest & Archdruid! (pool: 7G)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_priest', effectId: 'ext_act:1' },
      pass(), // +4G (pool: 11G)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_finale', xValue: 8 },
      pass(), // resolve Finale -> puts Craterhoof onto battlefield!
      pass(), // resolve Craterhoof ETB (+6/+6 Trample!)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_slc', defendingPlayerId: P2 },
          { attackerId: 'p1_hoof', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage -> both die!
    ],
    maxStepsHint: 7,
  },

  // =========================================================================
  // CATEGORY 2: ICONIC COMMANDER COMBOS (hard-06 to hard-12)
  // =========================================================================
  {
    id: 'hard-06',
    title: 'The Blood-Bond Cascade',
    difficulty: 'hard',
    theme: 'Vito + Exquisite Blood Infinite Drain',
    summary: 'Avacyn protects your opponent at 9 life, and you have just enough fast mana to assemble ONE half of the classic black combo—choose wisely.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Sanguine Bond costs 5 mana—too expensive to pair with Exquisite Blood AND still cast a trigger spell. Use Vito, Thorn of the Dusk Rose ({2}{B}) instead!',
    explanation:
      'Cast Dark Ritual (+{B}{B}{B}), tap Sol Ring and your Swamps, and cast Exquisite Blood ({4}{B}) plus Vito, Thorn of the Dusk Rose ({2}{B})—ignoring the 5-mana Sanguine Bond decoy. With one Mountain left, cast Lightning Bolt at your opponent for 3 damage: Exquisite Blood and Vito immediately lock into an infinite life-drain cascade until your opponent hits 0.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_eb', cardName: 'Exquisite Blood', zone: 'hand' },
        { id: 'p1_vito', cardName: 'Vito, Thorn of the Dusk Rose', zone: 'hand' },
        { id: 'p1_bond', cardName: 'Sanguine Bond', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // resolve Dark Ritual (pool: BBB)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_eb' },
      pass(), // resolve Exquisite Blood
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // resolve Lotus Petal
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_vito' },
      pass(), // resolve Vito
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Bolt -> 6 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 5 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 4 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 3 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 2 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 1 -> EB
      pass(), // EB -> Vito
      pass(), // Vito -> 0 -> lethal!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-07',
    title: 'Heliod’s Radiant Sharpshooter',
    difficulty: 'hard',
    theme: 'Heliod + Archangel of Thune + Sharpshooter vs. Vorinclex',
    summary: 'Your opponent’s Vorinclex cuts all your +1/+1 counters in half (down to zero!) while three tokens guard the ground.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Remove Vorinclex with Path to Exile (NOT Swords to Plowshares, which heals your opponent by 6!). Then give Goblin Sharpshooter Lifelink with Heliod and machine-gun every 1/1 token to pump your whole team four times.',
    explanation:
      'Cast Path to Exile targeting Vorinclex, Monstrous Raider so your counter triggers are no longer halved to zero (avoiding Swords to Plowshares, which would grant 6 life). Activate Heliod, Sun-Crowned ({1}{W}) to give Goblin Sharpshooter Lifelink. Ping all three 1/1 tokens one by one—each deals 1 lifelink damage (triggering both Archangel of Thune and Heliod), kills the token, and untaps Goblin Sharpshooter! Ping your opponent once more for a 4th round of counters, then attack with Archangel of Thune, Savannah Lions, and Grizzly Bears for exact lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        { id: 'p1_heliod', cardName: 'Heliod, Sun-Crowned', zone: 'battlefield' },
        { id: 'p1_sharp', cardName: 'Goblin Sharpshooter', zone: 'battlefield' },
        { id: 'p1_archangel', cardName: 'Archangel of Thune', zone: 'battlefield' },
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        { id: 'p1_bears', cardName: 'Grizzly Bears', zone: 'battlefield' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 20,
        cards: [
          { id: 'p2_vorinclex', cardName: 'Vorinclex, Monstrous Raider', zone: 'battlefield' },
          creatureToken('p2_tok_1', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
          creatureToken('p2_tok_2', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
          creatureToken('p2_tok_3', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p2_vorinclex' }] },
      pass(), // resolve Path to Exile
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_heliod',
        effectId: 'c1k_heliod_sun_crowned_2',
        targets: [{ type: 'card', instanceId: 'p1_sharp' }],
      },
      pass(), // resolve Heliod -> Sharpshooter has Lifelink!
      // Ping token 1
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sharp',
        effectId: 'ext_act:2',
        targets: [{ type: 'card', instanceId: 'p2_tok_1' }],
      },
      pass(), // ping resolves -> gain 1 life + token dies -> Heliod, Archangel, Sharpshooter triggers
      pass(), pass(), pass(),
      // Ping token 2
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sharp',
        effectId: 'ext_act:2',
        targets: [{ type: 'card', instanceId: 'p2_tok_2' }],
      },
      pass(),
      pass(), pass(), pass(),
      // Ping token 3
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sharp',
        effectId: 'ext_act:2',
        targets: [{ type: 'card', instanceId: 'p2_tok_3' }],
      },
      pass(),
      pass(), pass(), pass(),
      // Ping opponent for 1 + 4th round of counters!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sharp',
        effectId: 'ext_act:2',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(),
      pass(), pass(),
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_archangel', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
          { attackerId: 'p1_bears', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage -> exact lethal!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-08',
    title: 'Parun vs. Sheoldred’s Tax',
    difficulty: 'hard',
    theme: 'Niv-Mizzet + Veyran Survival Burn Chain',
    summary: 'You sit at just 5 life beneath an opposing Sheoldred, the Apocalypse—chaining card draw right now will drain you to zero before your spells resolve.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Remove Sheoldred with Pongify FIRST (surviving Niv-Mizzet’s single cast-draw at 3 life), then cast Veyran, Voice of Duality BEFORE chaining Frantic Search, Crash Through, and Slip Through Space!',
    explanation:
      'If you cast Veyran or Frantic Search while Sheoldred, the Apocalypse is alive, the doubled Niv-Mizzet draws drain you to 0 life. Instead, cast Pongify ({U}) targeting Sheoldred first (you draw 1, lose 2 life to 3, and destroy Sheoldred!). Next cast Veyran, Voice of Duality ({1}{U}{R}) to double every Niv-Mizzet draw and ping trigger—then chain Frantic Search ({2}{U}, untapping 3 lands!), Crash Through ({R}), and Slip Through Space ({U}) while Solphim doubles every ping (2 + 8 + 6 + 6) for exact 22 lethal damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 5,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Island', 4, 'p1_isl'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_niv', cardName: 'Niv-Mizzet, Parun', zone: 'battlefield' },
        { id: 'p1_solphim', cardName: 'Solphim, Mayhem Dominus', zone: 'battlefield' },
        { id: 'p1_pad1', cardName: 'Plains', zone: 'hand' },
        { id: 'p1_pad2', cardName: 'Forest', zone: 'hand' },
        { id: 'p1_pongify', cardName: 'Pongify', zone: 'hand' },
        { id: 'p1_veyran', cardName: 'Veyran, Voice of Duality', zone: 'hand' },
        { id: 'p1_fs', cardName: 'Frantic Search', zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_slip', cardName: 'Slip Through Space', zone: 'hand' },
        ...Array.from({ length: 14 }, (_, i) => ({
          id: `p1_lib_${i + 1}`,
          cardName: 'Island',
          zone: 'library' as const,
        })),
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 22,
        cards: [{ id: 'p2_sheoldred', cardName: 'Sheoldred, the Apocalypse', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pongify', targets: [{ type: 'card', instanceId: 'p2_sheoldred' }] },
      pass(), pass(), pass(), pass(), // Niv draw + Sheoldred drains 2 (5->3) + Niv pings p2 for 2 (22->20) + Pongify destroys Sheoldred!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_veyran' },
      pass(), // resolve Veyran
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fs' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 8 dmg (20->12) + untaps 3 lands!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 6 dmg (12->6)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p1_niv' }] },
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 6 dmg (6->0 exact lethal!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-09',
    title: 'Kiki-Jiki’s Conscripted Legion',
    difficulty: 'hard',
    theme: 'Postcombat Main Rituals + Terror of the Peaks + Kiki-Conscripts Combo',
    summary: 'Combat has already ended in your Postcombat Main Phase, so hasty tokens cannot attack. Chain exact ritual mana to deploy Terror of the Peaks before starting the Kiki-Conscripts loop!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'postcombat_main',
    hint: 'There is no combat phase left this turn! Chain Pyretic Ritual into Seething Song to reach exact 5 red mana for Terror of the Peaks ({3}{R}{R}), then loop Kiki-Jiki copying Zealous Conscripts four times (3 ETB damage each = exact 12 lethal)!',
    explanation:
      'Because you are already in your Postcombat Main Phase, cloning Zealous Conscripts without a payoff deals zero damage. Tap your two Mountains to cast Pyretic Ritual ({1}{R} -> {R}{R}{R}) and chain Seething Song ({2}{R} -> {R}{R}{R}{R}{R}), producing exact 5 red mana to cast Terror of the Peaks ({3}{R}{R}). Now tap Kiki-Jiki, Mirror Breaker to copy Zealous Conscripts: each 3/3 hasty token triggers Terror of the Peaks for 3 direct damage while its ETB untaps Kiki-Jiki! Repeat 4 times for exact 12 burn lethal right over Avacyn.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        { id: 'p1_kiki', cardName: 'Kiki-Jiki, Mirror Breaker', zone: 'battlefield' },
        { id: 'p1_conscripts', cardName: 'Zealous Conscripts', zone: 'battlefield' },
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_terror', cardName: 'Terror of the Peaks', zone: 'hand' },
        { id: 'p1_treason', cardName: 'Act of Treason', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), // +3R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), // +5R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_terror' },
      pass(), // resolve Terror of the Peaks
      // Loop 1 (12 -> 9)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_kiki', effectId: 'c1k_kiki_jiki_mirror_breaker_0', targets: [{ type: 'card', instanceId: 'p1_conscripts' }] },
      pass(), pass(), pass(),
      // Loop 2 (9 -> 6)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_kiki', effectId: 'c1k_kiki_jiki_mirror_breaker_0', targets: [{ type: 'card', instanceId: 'p1_conscripts' }] },
      pass(), pass(), pass(),
      // Loop 3 (6 -> 3)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_kiki', effectId: 'c1k_kiki_jiki_mirror_breaker_0', targets: [{ type: 'card', instanceId: 'p1_conscripts' }] },
      pass(), pass(), pass(),
      // Loop 4 (3 -> 0 exact lethal!)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_kiki', effectId: 'c1k_kiki_jiki_mirror_breaker_0', targets: [{ type: 'card', instanceId: 'p1_conscripts' }] },
      pass(), pass(), pass(),
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-10',
    title: 'Dualcaster’s Stack Echo',
    difficulty: 'hard',
    theme: 'Hold Priority + Dualcaster Mage Spell Copy',
    summary: 'A single copy of Gray Merchant of Asphodel falls far short—boost your black devotion FIRST, then hold priority on the stack to copy your own Twinflame!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Dark Ritual and Vampire Nighthawk FIRST to raise your black devotion before copying Gary! Then cast Seething Song -> Twinflame targeting Gray Merchant -> HOLD PRIORITY and flash in Dualcaster Mage to copy Twinflame on the stack.',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}) and deploy Vampire Nighthawk ({1}{B}{B}) first so your black devotion climbs by 2 pips before any Gray Merchant copies enter. Next cast Seething Song ({2}{R} -> {R}{R}{R}{R}{R}) for exact mana. Cast Twinflame ({1}{R}) targeting Gray Merchant of Asphodel, then immediately HOLD PRIORITY and flash in Dualcaster Mage ({1}{R}{R})! Dualcaster’s ETB copies Twinflame on the stack: copy #1 creates a Gray Merchant at 6 black devotion (draining 6 each), and the original Twinflame creates a second Gray Merchant at 8 black devotion (draining 8 more = exact 14 lethal to both opponents!).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_nighthawk', cardName: 'Vampire Nighthawk', zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_twin', cardName: 'Twinflame', zone: 'hand' },
        { id: 'p1_dual', cardName: 'Dualcaster Mage', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 14,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_nighthawk' },
      pass(), // Vampire Nighthawk adds +2B devotion BEFORE Twinflame!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), // resolve Seething Song (+5R)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_twin', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      // HOLD PRIORITY! Do NOT pass — immediately flash Dualcaster Mage!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dual' },
      pass(), // resolve Dualcaster Mage -> ETB on stack
      pass(), // resolve Dualcaster ETB -> copies Twinflame!
      pass(), // resolve Twinflame copy -> Gary #2 enters!
      pass(), // resolve Gary #2 ETB (6 drain each -> 8)
      pass(), // resolve original Twinflame -> Gary #3 enters!
      pass(), // resolve Gary #3 ETB (8 drain each -> 0 exact lethal!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-11',
    title: 'Godo’s Endless Warlord',
    difficulty: 'hard',
    theme: 'cEDH 11-Mana Godo + Helm of the Host',
    summary: 'Godo waits in the Command Zone with Helm of the Host buried in your library. Count the classic 11-mana red ritual sequence to sweep both seats.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Count to 11 exact mana: Jeska’s Will (reading your opponent’s 5-card hand) -> Seething Song -> Mana Vault + Lotus Petal -> cast Godo from the Command Zone -> equip Helm of the Host ({5}) -> chain infinite combats!',
    explanation:
      'Tap your three Mountains to cast Jeska’s Will, adding 5 red mana equal to Table Boss’s 5-card hand. Chain Seething Song ({2}{R} -> 7 {R}), tap Mana Vault (+3 {C}) and crack Lotus Petal (+{R}) for exact 11 mana. Cast Godo, Bandit Warlord ({5}{R}) from the Command Zone to tutor Helm of the Host directly onto the battlefield, spend your exact remaining 5 mana to equip Helm to Godo, and enter combat: Helm spawns a hasty non-legendary Godo each combat step, triggering extra combat after extra combat until both opponents fall!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'battlefield' },
        { id: 'p1_godo', cardName: 'Godo, Bandit Warlord', zone: 'command', isCommander: true },
        { id: 'p1_jw', cardName: "Jeska's Will", zone: 'hand' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_lib_mtn1', cardName: 'Mountain', zone: 'library' },
        { id: 'p1_lib_mtn2', cardName: 'Mountain', zone: 'library' },
        { id: 'p1_lib_mtn3', cardName: 'Mountain', zone: 'library' },
        { id: 'p1_helm', cardName: 'Helm of the Host', zone: 'library' },
        { id: 'p1_lib_mtn4', cardName: 'Mountain', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 6,
        cards: [
          { id: 'p2_h1', cardName: 'Island', zone: 'hand' },
          { id: 'p2_h2', cardName: 'Island', zone: 'hand' },
          { id: 'p2_h3', cardName: 'Island', zone: 'hand' },
          { id: 'p2_h4', cardName: 'Island', zone: 'hand' },
          { id: 'p2_h5', cardName: 'Island', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 6,
        cards: [],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_jw' },
      pass(), // resolve Jeska's Will -> +5R
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), // resolve Seething Song -> 7R
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' }, // +3C -> 10
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'R' },
      pass(), // +1R -> 11 mana!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_godo', fromZone: 'command' },
      pass(), // resolve Godo -> ETB on stack
      pass(), // resolve Godo ETB -> puts Helm of the Host onto battlefield!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_helm',
        effectId: 't5_helm_of_the_host_equip',
        targets: [{ type: 'card', instanceId: 'p1_godo' }],
      },
      pass(), // resolve Equip Helm onto Godo
      pass(), // -> beginning_of_combat #1 (Helm triggers!)
      pass(), // resolve Helm #1 -> spawns hasty Godo token #1 (tcopy_30_5_28_0) + ETB on stack
      pass(), // resolve Godo token #1 ETB
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'tcopy_30_5_28_0', defendingPlayerId: P2 }],
      },
      pass(), // resolve Godo token #1 extra-combat trigger!
      pass(), // -> declare_blockers #1
      pass(), // -> combat_damage #1 (p2: 6 -> 3)
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2 (Helm triggers #2!)
      pass(), // resolve Helm #2 -> spawns hasty Godo token #2 (tcopy_56_5_29_0) + ETB
      pass(), // resolve Godo token #2 ETB
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'tcopy_30_5_28_0', defendingPlayerId: P2 },
          { attackerId: 'tcopy_56_5_29_0', defendingPlayerId: P3 },
        ],
      },
      pass(), // resolve Godo token #1 extra-combat trigger
      pass(), // resolve Godo token #2 extra-combat trigger
      pass(), // -> declare_blockers #2
      pass(), // -> combat_damage #2 (p2: 3 -> 0 DEAD!, p3: 6 -> 3)
      pass(), // -> end_of_combat #2
      pass(), // -> beginning_of_combat #3 (Helm triggers #3!)
      pass(), // resolve Helm #3
      pass(), // resolve Godo token #3 ETB
      pass(), // -> declare_attackers #3
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'tcopy_30_5_28_0', defendingPlayerId: P3 },
          { attackerId: 'tcopy_56_5_29_0', defendingPlayerId: P3 },
        ],
      },
      pass(), // resolve Godo extra-combat trigger(s)
      pass(),
      pass(), // -> declare_blockers #3
      pass(), // -> combat_damage #3 (p3: 3 -> -3 DEAD!)
    ],
    maxStepsHint: 8,
  },

  {
    id: 'hard-12',
    title: 'Venomous Sharpshooter Wipe',
    difficulty: 'hard',
    theme: 'Shadowspear + Goblin Sharpshooter + Basilisk Collar',
    summary: 'Avacyn grants your opponent’s four massive blockers Indestructible. Strip their armor, lace Sharpshooter with venom, and clear the entire field.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Activate Shadowspear ({1}) FIRST to strip Indestructible, equip Basilisk Collar ({2}) to Goblin Sharpshooter for Deathtouch + Lifelink, then machine-gun all four blockers and ping face to drain with Vito before attacking.',
    explanation:
      'Activate Shadowspear ({1}) so your opponent’s creatures lose Indestructible until end of turn. Equip Basilisk Collar ({2}) to Goblin Sharpshooter, granting Deathtouch and Lifelink. Ping Avacyn, Gigantosaurus, Elder Gargaroth, and Hornet Queen one by one—each dies to 1 Deathtouch damage, untapping Sharpshooter, gaining 1 life, and triggering Vito, Thorn of the Dusk Rose for 1 life loss! Ping your opponent once more (+1 Vito trigger = 6 total damage/drain), then swing into an empty board with Steel Hellkite (5) and Savannah Lions (2) for exact 13 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_spear', cardName: 'Shadowspear', zone: 'battlefield' },
        { id: 'p1_collar', cardName: 'Basilisk Collar', zone: 'battlefield' },
        { id: 'p1_sharp', cardName: 'Goblin Sharpshooter', zone: 'battlefield' },
        { id: 'p1_vito', cardName: 'Vito, Thorn of the Dusk Rose', zone: 'battlefield' },
        { id: 'p1_hellkite', cardName: 'Steel Hellkite', zone: 'battlefield' },
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 13,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_spear', effectId: 't5_shadowspear_strip' },
      pass(), // strip Indestructible from opponent's board
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_collar',
        effectId: 'ext_kw:equip:2',
        targets: [{ type: 'card', instanceId: 'p1_sharp' }],
      },
      pass(), // equip Basilisk Collar -> Deathtouch + Lifelink!
      // Ping Avacyn
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), pass(), pass(),
      // Ping Gigantosaurus
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_giga' }] },
      pass(), pass(), pass(),
      // Ping Elder Gargaroth
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_gargaroth' }] },
      pass(), pass(), pass(),
      // Ping Hornet Queen
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_queen' }] },
      pass(), pass(), pass(),
      // Ping face (+1 dmg + 1 Vito drain -> p2: 13 -> 7!)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P2 }] },
      pass(), pass(),
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_hellkite', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage -> exact 13 lethal!
    ],
    maxStepsHint: 8,
  },

  // =========================================================================
  // CATEGORY 3: TRIGGER DOUBLERS, CLONES & COPY COMBOS (hard-13 to hard-17)
  // =========================================================================
  {
    id: 'hard-13',
    title: 'Panharmonicon Devotion Engine',
    difficulty: 'hard',
    theme: 'Panharmonicon + Gray Merchant + Reanimate Loop',
    summary: 'Three opponents sit comfortably at 28 life behind towering blockers. Double your black devotion triggers—and reuse Gray Merchant—using every single drop of mana.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Panharmonicon BEFORE Gray Merchant of Asphodel! After both doubled ETB triggers drain 14 life from every opponent, sacrifice Gray Merchant to Ashnod’s Altar and Reanimate it to drain 14 more.',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}) and tap Sol Ring + two Swamps to deploy Panharmonicon ({4}) FIRST. Next cast Gray Merchant of Asphodel ({3}{B}{B}): at 7 black devotion (Bolas’s Citadel 3 + The Meathook Massacre 2 + Gary 2), Panharmonicon triggers Gary twice for 14 drain to all three opponents (28 -> 14). Sacrifice Gray Merchant to Ashnod’s Altar, spend your final Swamp on Reanimate targeting Gray Merchant, and resolve two more doubled devotion triggers to wipe the entire 4-player pod from 28 to 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Swamp', 6, 'p1_swp'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_pan', cardName: 'Panharmonicon', zone: 'hand' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 28,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 28,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 28,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pan' },
      pass(), // resolve Panharmonicon
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gary' },
      pass(), // resolve Gary -> 2 ETBs on stack!
      pass(), // Gary ETB #1 (7 drain each -> 21)
      pass(), // Gary ETB #2 (7 drain each -> 14)
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // resolve Ashnod's Altar -> Meathook Massacre triggers!
      pass(), // resolve Meathook Massacre trigger (14 -> 13)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // resolve Reanimate -> Gary re-enters -> 2 ETBs on stack!
      pass(), // Gary ETB #3 (7 drain each -> 6)
      pass(), // Gary ETB #4 (7 drain each -> -1 ALL DEAD!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-14',
    title: 'Kokusho’s Triple Requiem',
    difficulty: 'hard',
    theme: 'Zero-X Meathook + Kokusho Sac/Reanimate Chain',
    summary: 'Two opponents stand at 18 life behind impenetrable defenses. Sequence your sweeper at X=0 and chain two reanimation spells to drain both seats to zero.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast The Meathook Massacre for X=0 FIRST so every Kokusho death drains an extra 1 life from each opponent (6 per death × 3 = 18)! Sacrifice Kokusho to Ashnod’s Altar, then chain Reanimate -> sacrifice -> Animate Dead -> sacrifice.',
    explanation:
      'Cast Dark Ritual and deploy The Meathook Massacre for X=0 ({B}{B}) BEFORE sacrificing anything—the enchantment stays on the battlefield without shrinking Kokusho and adds 1 life loss per death! Now sacrifice Kokusho, the Evening Star to Ashnod’s Altar (+{C}{C}): Kokusho drains 5 from both opponents and gains you life while The Meathook Massacre drains 1 more (18 -> 12). Reanimate Kokusho ({B}, paying 6 life safely) and sacrifice it again (12 -> 6). Finally, cast Animate Dead ({1}{B}) on Kokusho and sacrifice it a third time to eliminate both opponents at exact 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 8,
      cards: [
        ...lands('Swamp', 4, 'p1_swp'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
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
        life: 18,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 0 },
      pass(), // resolve Meathook X=0 -> ETB on stack
      pass(), // resolve Meathook ETB (-0/-0)
      // Sac #1
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(), // Altar + Kokusho (5) + Meathook (1) -> both at 12!
      // Reanimate Kokusho
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Reanimate (loses 6 life safely)
      // Sac #2
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(), // Altar + Kokusho (5) + Meathook (1) -> both at 6!
      // Animate Dead Kokusho
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Animate Dead -> ETB on stack
      pass(), // resolve Animate Dead ETB -> returns Kokusho!
      // Sac #3 -> both die at exact 0!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(),
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-15',
    title: 'Exponential Squirrel Storm',
    difficulty: 'hard',
    theme: 'Doubling Season + Chatterfang + Second Harvest',
    summary: 'Three opponents sit at 34 life each. Use Ashnod’s Altar to bootstrap Doubling Season and Chatterfang BEFORE unleashing your token explosion.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Sacrifice two of your three starting Goblins to Ashnod’s Altar (+4 {C}) to cast Doubling Season while saving green mana, then deploy Chatterfang -> Dragon Fodder -> sacrifice your third starting Goblin to fund Second Harvest!',
    explanation:
      'Sacrifice two of your three starting Goblin tokens to Ashnod’s Altar (+{C}{C}{C}{C}) and tap one Forest to cast Doubling Season ({4}{G}). Next cast Chatterfang, Squirrel General ({2}{G}) using three Forests (triggering Impact Tremors: 34 -> 33), then cast Dragon Fodder ({1}{R}) using your Mountains: Doubling Season + Chatterfang turns 2 Goblins into 4 Goblins + 4 Squirrels = 8 Impact Tremors triggers (33 -> 25). Sacrifice your third starting Goblin token to Ashnod’s Altar (+{C}{C}) and tap your final two Forests to cast Second Harvest ({2}{G}{G}), spawning 32 doubled tokens (16 Goblins/Squirrels doubled with Chatterfang) so 25 Impact Tremors triggers wipe all three opponents from 25 to 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Forest', 6, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_tremors', cardName: 'Impact Tremors', zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_ds', cardName: 'Doubling Season', zone: 'hand' },
        { id: 'p1_chatter', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_fodder', cardName: 'Dragon Fodder', zone: 'hand' },
        { id: 'p1_harvest', cardName: 'Second Harvest', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 34,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 34,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 34,
        cards: [{ id: 'p4_queen', cardName: 'Hornet Queen', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_1' }],
      },
      pass(), // +2C
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_2' }],
      },
      pass(), // +2C (pool: 4C)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ds' },
      pass(), // resolve Doubling Season (5 Forests + 2 Mountains left!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
      pass(), // resolve Chatterfang -> triggers Impact Tremors! (34 -> 33)
      pass(), // resolve Impact Tremors
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fodder' },
      pass(), // resolve Dragon Fodder -> 4 Goblins + 4 Squirrels -> 8 Impact Tremors triggers! (33 -> 25)
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_3' }],
      },
      pass(), // +2C -> now 2 Forests + 2C = exact 2GG for Second Harvest!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_harvest' },
      pass(), // resolve Second Harvest -> 32 tokens -> 32 Impact Tremors triggers -> all 3 opps die!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(),
    ],
    maxStepsHint: 6,
  },

  {
    id: 'hard-16',
    title: 'Triple Combat Warleader',
    difficulty: 'hard',
    theme: 'Aurelia + Isshin Triple Combat (Exact 21 Commander Damage)',
    summary: 'Table Boss sits at 40 life behind Elder Gargaroth while Pod Rival hides at 18 life behind Wall of Omens. Two combats aren’t enough—unlock three!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Isshin, Two Heavens as One BEFORE combat so Aurelia’s attack trigger fires TWICE (3 total combats!). Equip Blackblade Reforged to Aurelia (making her 7/8 with your 4 lands) and exile Elder Gargaroth—7 × 3 = exact 21 Commander Damage!',
    explanation:
      'Tap your Sol Ring, Arcane Signet, and exact four lands to cast Isshin, Two Heavens as One ({R}{W}{B}), equip Blackblade Reforged ({3} on a Legendary creature -> +4/+4 makes Aurelia 7/8!), and cast Path to Exile ({W}) on Elder Gargaroth. Enter Combat 1 and attack Table Boss with Aurelia and Pod Rival with vigilant Akroma, Angel of Wrath: Isshin doubles Aurelia’s attack trigger, queuing TWO extra combats! Across three combats, Aurelia deals 7 + 7 + 7 = exact 21 Commander Damage to Table Boss while Akroma (staying untapped via Vigilance!) deals 6 + 6 + 6 = exact 18 flying damage to Pod Rival!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_signet', cardName: 'Arcane Signet', zone: 'battlefield' },
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'battlefield', isCommander: true },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_blackblade', cardName: 'Blackblade Reforged', zone: 'battlefield' },
        { id: 'p1_isshin', cardName: 'Isshin, Two Heavens as One', zone: 'hand' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        cards: [{ id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 18,
        cards: [{ id: 'p3_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_isshin' },
      pass(), // resolve Isshin
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_blackblade',
        effectId: 't5_blackblade_equip',
        targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
      },
      pass(), // equip Blackblade onto Aurelia (+4/+4 -> 7/8!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p2_gargaroth' }] },
      pass(), // exile Elder Gargaroth
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p1_akroma', defendingPlayerId: P3 },
        ],
      },
      pass(), // Aurelia trigger #1
      pass(), // Aurelia trigger #2 (Isshin!)
      pass(), // -> declare_blockers #1
      pass(), // -> first_strike_damage #1 (Akroma 6 -> p3: 12)
      pass(), // -> combat_damage #1 (Aurelia cmd: 7)
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p1_akroma', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers #2
      pass(), // -> first_strike_damage #2 (Akroma 6 -> p3: 6)
      pass(), // -> combat_damage #2 (Aurelia cmd: 14)
      pass(), // -> end_of_combat #2
      pass(), // -> beginning_of_combat #3
      pass(), // -> declare_attackers #3
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p1_akroma', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers #3
      pass(), // -> first_strike_damage #3 (Akroma 6 -> p3: 0 DEAD!)
      pass(), // -> combat_damage #3 (Aurelia cmd: 21 LETHAL!)
    ],
    maxStepsHint: 6,
  },

  {
    id: 'hard-17',
    title: 'Twin Peaks of Terror',
    difficulty: 'hard',
    theme: 'Panharmonicon + Twinflame + Terror of the Peaks + Ghalta',
    summary: 'Two opponents sit at 34 and 24 life behind giant walls. Multiply your Terror of the Peaks triggers BEFORE slamming a two-mana Ghalta!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Panharmonicon FIRST, then copy Terror of the Peaks with Twinflame (doubled ETB deals 10!), and ONLY THEN cast Ghalta, Primal Hunger for {G}{G}—triggering TWO Terrors TWICE each for 48 direct damage!',
    explanation:
      'Tap Sol Ring and two Mountains to cast Panharmonicon ({4}) first. Cast Twinflame ({1}{R}) targeting Terror of the Peaks: the hasty 5/4 Terror copy enters and triggers the original Terror twice via Panharmonicon for 10 direct damage! Now your 15 total power discounts Ghalta, Primal Hunger all the way down to {G}{G}. Cast Ghalta (12/12): BOTH Terrors trigger TWICE each for 4 × 12 = 48 direct damage, sweeping both opponents from 34 and 24 to 0!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Mountain', 4, 'p1_mtn'),
        ...lands('Forest', 2, 'p1_for'),
        { id: 'p1_terror', cardName: 'Terror of the Peaks', zone: 'battlefield' },
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_pan', cardName: 'Panharmonicon', zone: 'hand' },
        { id: 'p1_twin', cardName: 'Twinflame', zone: 'hand' },
        { id: 'p1_ghalta', cardName: 'Ghalta, Primal Hunger', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 34,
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
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pan' },
      pass(), // resolve Panharmonicon
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_twin', targets: [{ type: 'card', instanceId: 'p1_terror' }] },
      pass(), // resolve Twinflame -> Terror copy enters -> 2 triggers (5 + 5 = 10 to p2 -> 24!)
      pass(),
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ghalta' },
      pass(), // resolve Ghalta (12/12) -> 4 Terror triggers (12 × 4 = 48!)
      pass(), // 12 to p2 (12)
      pass(), // 12 to p2 (0 DEAD!)
      pass(), // 12 to p3 (12)
      pass(), // 12 to p3 (0 DEAD!)
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // CATEGORY 4: GRAVEYARD, REANIMATOR & SACRIFICE CHAINS (hard-18 to hard-22)
  // =========================================================================
  {
    id: 'hard-18',
    title: 'Bog Before the Living Dead',
    difficulty: 'hard',
    theme: 'Bojuka Bog Graveyard Hate + Living Death',
    summary: 'Your opponent’s graveyard is packed with Avacyn, Hornet Queen, and Elder Gargaroth—casting Living Death prematurely hands them the game!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Play Bojuka Bog FIRST to exile your opponent’s stacked graveyard, cast Cruel Celebrant BEFORE wiping, then cast Living Death so all battlefield creatures die while ONLY your hasty Akroma returns!',
    explanation:
      'Play Bojuka Bog first to exile Avacyn, Hornet Queen, and Elder Gargaroth from your opponent’s graveyard. Next cast Cruel Celebrant ({W}{B}) before casting Living Death ({3}{B}{B})—avoiding the Damnation decoy! Living Death forces every creature on the battlefield to be sacrificed (triggering Blood Artist and Cruel Celebrant for 4 life drain, dropping your opponent from 10 to 6) and returns ONLY your hasty Akroma, Angel of Wrath to an empty battlefield for exact 6 lethal combat damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 6, 'p1_swp'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_ba', cardName: 'Blood Artist', zone: 'battlefield' },
        { id: 'p1_rats', cardName: 'Typhoid Rats', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'graveyard' },
        { id: 'p1_bog', cardName: 'Bojuka Bog', zone: 'hand' },
        { id: 'p1_celeb', cardName: 'Cruel Celebrant', zone: 'hand' },
        { id: 'p1_ld', cardName: 'Living Death', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [
          { id: 'p2_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'graveyard' },
          { id: 'p2_queen', cardName: 'Hornet Queen', zone: 'graveyard' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'graveyard' },
        ],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_bog' },
      pass(), // resolve Bojuka Bog ETB -> exiles p2's graveyard!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_celeb' },
      pass(), // resolve Cruel Celebrant
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ld' },
      pass(), // resolve Living Death -> 4 drain triggers!
      pass(), pass(), pass(), pass(), // resolve all 4 drain triggers (10 -> 6!)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_akroma', defendingPlayerId: P2 }],
      },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage -> Akroma deals exact 6 lethal!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-19',
    title: 'Entomb, Witness & Reanimate',
    difficulty: 'hard',
    theme: 'Golgari Graveyard Toolbox (Entomb + Reanimate + Animate Dead + Eternal Witness)',
    summary: 'Gray Merchant of Asphodel is still sitting in your library while two opponents guard 21 life each. Tutor, reanimate, sacrifice, and loop it THREE times!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Entomb Gray Merchant of Asphodel first, Reanimate it (drain 7), sacrifice it to Ashnod’s Altar, Animate Dead it (drain 8), sacrifice it AGAIN, then cast Eternal Witness to buy back Animate Dead and reanimate Gary a third time!',
    explanation:
      'Cast Entomb ({B}) to bury Gray Merchant of Asphodel from your library straight into your graveyard. Cast Reanimate ({B}) to bring Gary back (draining 7 from both opponents!). Sacrifice Gary to Ashnod’s Altar (+{C}{C} and Bastion drain), cast Animate Dead ({1}{B}) for a second 8-life drain, and sacrifice Gary again (sending Animate Dead to the top of your graveyard!). Now cast Eternal Witness ({1}{G}{G}) to return Animate Dead to hand, cast Dark Ritual (+{B}{B}{B}), and recast Animate Dead targeting Gray Merchant for a third devotion drain that eliminates both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Swamp', 4, 'p1_swp'),
        ...lands('Forest', 2, 'p1_for'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_exq', cardName: 'Exquisite Blood', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'library' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_entomb', cardName: 'Entomb', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_ewit', cardName: 'Eternal Witness', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 21,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 21,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
      pass(), // Entomb -> Gary to GY
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Reanimate -> Gary ETB
      pass(), // Gary drain #1 (7 -> 14) + Exquisite Blood triggers
      pass(), pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // resolve Altar (+2C) -> Bastion triggers (14 -> 13) + Exquisite Blood
      pass(), pass(), pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // resolve Animate Dead -> ETB
      pass(), // Animate Dead ETB -> Gary returns!
      pass(), // Gary drain #2 (8 black devotion with Animate Dead! -> 5) + Exquisite Blood
      pass(), pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // resolve Altar (+2C) -> Bastion (5 -> 4) + Exquisite Blood
      pass(), pass(), pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ewit' },
      pass(), // resolve Eternal Witness -> ETB
      pass(), // EW ETB returns Animate Dead to hand!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // resolve Animate Dead -> ETB
      pass(), // Animate Dead ETB -> Gary returns!
      pass(), // Gary drain #3 -> BOTH DEAD!
    ],
    maxStepsHint: 9,
  },

  {
    id: 'hard-20',
    title: 'Meathook Aristocrats Wipe',
    difficulty: 'hard',
    theme: 'Mayhem Devil + Ashnod’s Altar + The Meathook Massacre',
    summary: 'All three Commander opponents cling to 16 life across a crowded table. Choose the right sweeper, fuel X with Ashnod’s Altar, and stack your death triggers.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Mayhem Devil FIRST, then sacrifice TWO Goblin tokens to Ashnod’s Altar (+{C}{C}{C}{C}, triggering Mayhem Devil, Zulaport, and Cruel Celebrant twice) so your 2 remaining Swamps + colorless mana legally fund The Meathook Massacre at X=3—wiping all 4 remaining own creatures simultaneously!',
    explanation:
      'Damnation is a decoy—it misses The Meathook Massacre’s extra death triggers. Instead, cast Mayhem Devil ({1}{B}{R}) first, leaving two untapped Swamps. Sacrifice two Goblin tokens to Ashnod’s Altar (+4 {C}), triggering Mayhem Devil (2 damage to Table Boss), Zulaport Cutthroat (2 to each), and Cruel Celebrant (2 to each) while dropping opponents to 10, 12, and 12 life. Spend 3 colorless from your pool plus both remaining Swamps to cast The Meathook Massacre for X=3 ({3}{B}{B}): when X=3 wipes all four of your remaining creatures simultaneously (your 3rd Goblin token, Zulaport, Celebrant, and Mayhem Devil), Zulaport (4), Cruel Celebrant (4), and Meathook Massacre (4) all see every death—draining exact 12 more from every opponent for a full-table wipe!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 4, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_zulaport', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_celeb', cardName: 'Cruel Celebrant', zone: 'battlefield' },
        { id: 'p1_devil', cardName: 'Mayhem Devil', zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
        { id: 'p1_damnation', cardName: 'Damnation', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 16,
        cards: [{ id: 'p2_bears', cardName: 'Grizzly Bears', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 16,
        cards: [{ id: 'p3_bears', cardName: 'Grizzly Bears', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 16,
        cards: [{ id: 'p4_bears', cardName: 'Grizzly Bears', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
      pass(), // resolve Mayhem Devil (2 Swamps left!)
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_1' }],
      },
      pass(), pass(), pass(), pass(), // Altar (+2C) -> Mayhem Devil + Zulaport + Celebrant triggers!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_2' }],
      },
      pass(), pass(), pass(), pass(), // 2nd sac -> pool: 4C + 2 Swamps -> X=3!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 3 },
      pass(), // resolve Meathook -> ETB -3/-3 on stack
      pass(), // resolve -3/-3 -> kills tok_3, Zulaport, Celebrant, Devil + 3 Bears!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), pass(),
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-21',
    title: 'Clamping into the Combo',
    difficulty: 'hard',
    theme: 'Skullclamp + Pitiless Plunderer + Ashnod’s Altar',
    summary: 'Your hand holds only a decoy Shock, yet you know your top four library cards are Dark Ritual, Lotus Petal, Sol Ring, and Exsanguinate. Dig for them without wasting your tokens!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Do NOT sacrifice all your tokens to Ashnod’s Altar first! Equip Skullclamp ({1}) to two 1/1 Goblins so each dies to -1 toughness, draws 2 combo cards, and spawns a Treasure from Pitiless Plunderer—then sacrifice the other two Goblins to Ashnod’s Altar, crack all four Treasures, and cast an exact X=11 Exsanguinate.',
    explanation:
      'Equip Skullclamp ({1}) to Goblin #1: it immediately dies to 0 toughness, triggering Pitiless Plunderer (creating Treasure #1) and Skullclamp (drawing Dark Ritual and Lotus Petal). Equip Skullclamp ({1}) to Goblin #2 to draw Sol Ring and Exsanguinate plus Treasure #2! Cast Dark Ritual ({B} -> 3 {B}), Lotus Petal (+{B} -> 4 {B}), and Sol Ring (3 {B} + 2 {C} = 5 mana). Sacrifice Goblin #3 and Goblin #4 to Ashnod’s Altar (+4 {C} -> 9 mana, while Pitiless Plunderer creates Treasures #3 & #4!), crack all four Treasures (+4 {B} -> 13 total mana!), and cast Exsanguinate for X=11 ({11}{B}{B}) to kill both opponents at exact 0.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_clamp', cardName: 'Skullclamp', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        creatureToken('p1_tok_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_tok_4', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        { id: 'p1_plunderer', cardName: 'Pitiless Plunderer', zone: 'battlefield' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'library' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'library' },
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'library' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'library' },
        { id: 'p1_lib_swp', cardName: 'Swamp', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 11,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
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
      pass(), // equip resolves -> tok_1 dies -> Plunderer + Skullclamp triggers!
      pass(), pass(), // draws Dark Ritual + Lotus Petal + creates Treasure #1!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_clamp',
        effectId: 'skullclamp_equip',
        targets: [{ type: 'card', instanceId: 'p1_tok_2' }],
      },
      pass(),
      pass(), pass(), // draws Sol Ring + Exsanguinate + creates Treasure #2!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
      pass(),
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_sol' },
      pass(),
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_3' }],
      },
      pass(), // Altar #1 sacrifices tok_3 (+2C) -> Plunderer triggers!
      pass(), // Treasure #3 created!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_tok_4' }],
      },
      pass(), // Altar #2 sacrifices tok_4 (+2C) -> Plunderer triggers!
      pass(), // Treasure #4 created!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_7_6_27_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // crack Treasure #1 (+1B -> 10 mana)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_17_6_27_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // crack Treasure #2 (+1B -> 11 mana)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_44_6_27_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // crack Treasure #3 (+1B -> 12 mana)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_51_6_27_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
      pass(), // crack Treasure #4 (+1B -> exact 13 mana in pool!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 11 },
      pass(), // Exsanguinate X=11 -> both opponents die at exact 0!
    ],
    maxStepsHint: 9,
  },

  {
    id: 'hard-22',
    title: 'Morbid Slip Through Elesh Norn',
    difficulty: 'hard',
    theme: 'Morbid Tragic Slip vs. Avacyn + Elesh Norn Lock',
    summary: 'Avacyn grants Elesh Norn Indestructible while Elesh Norn shrinks your team by -2/-2. Crack the lock in the exact legal order!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Infernal Grasp cannot kill Elesh Norn while Avacyn is alive, and Tragic Slip is only -1/-1 without Morbid! Sacrifice Watchwolf to Ashnod’s Altar first to enable Morbid (-13/-13 kills Indestructible Avacyn!), THEN kill Elesh Norn and Animate Dead Akroma.',
    explanation:
      'Sacrifice Watchwolf (currently 1/1 under Elesh Norn) to Ashnod’s Altar (+{C}{C} and enables Morbid!). Cast Tragic Slip ({B}) targeting Avacyn, Angel of Hope—Morbid gives -13/-13, killing the 10/10 Indestructible Angel via state-based actions! Now Elesh Norn loses Indestructible, so cast Infernal Grasp ({1}{B}) to destroy her (restoring Leatherback Baloth from 2/3 back to 4/5). Finally, cast Animate Dead ({1}{B}) returning Akroma, Angel of Wrath (5/6 Flying First Strike Haste) from your graveyard and attack with both creatures for exact 9 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
        { id: 'p1_baloth', cardName: 'Leatherback Baloth', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'graveyard' },
        { id: 'p1_slip', cardName: 'Tragic Slip', zone: 'hand' },
        { id: 'p1_grasp', cardName: 'Infernal Grasp', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_norn', cardName: 'Elesh Norn, Grand Cenobite', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_wolf' }],
      },
      pass(), // resolve Ashnod's Altar (+2C & Morbid active!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), // Morbid Tragic Slip (-13/-13) kills Avacyn!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grasp', targets: [{ type: 'card', instanceId: 'p2_norn' }] },
      pass(), // Infernal Grasp kills Elesh Norn!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_akroma' }] },
      pass(), // resolve Animate Dead -> ETB
      pass(), // Animate Dead ETB returns Akroma (5/6 Haste)!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_baloth', defendingPlayerId: P2 },
          { attackerId: 'p1_akroma', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Akroma 5)
      pass(), // -> combat_damage (Baloth 4 -> exact 9 lethal!)
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // CATEGORY 5: INTERACTION, LOCKS, COUNTERSPELL WARS & STACK TRAPS (hard-23 to hard-27)
  // =========================================================================
  {
    id: 'hard-23',
    title: 'Strip the Indestructible Aegis',
    difficulty: 'hard',
    theme: 'Shadowspear Strip + Heroic Intervention + Wrath of God',
    summary: 'Avacyn shields your opponent’s army with Indestructible while Carnage Tyrant shrugs off targeted removal with Hexproof.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Activate Shadowspear ({1}) FIRST to strip Indestructible and Hexproof from your opponent’s creatures, cast Heroic Intervention to protect YOUR board, THEN cast Wrath of God to clear only their side!',
    explanation:
      'Spend {1} to activate Shadowspear, stripping Indestructible and Hexproof from Avacyn, Carnage Tyrant, and Hornet Queen until end of turn. Next cast Heroic Intervention ({1}{G}) so Elder Gargaroth and Akroma gain Indestructible. Finally cast Wrath of God ({2}{W}{W}) using your exact remaining mana: your opponent’s entire wall is wiped while both of your 6/6 attackers survive untouched and swing for exact 12 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Plains', 2, 'p1_pln'),
        { id: 'p1_spear', cardName: 'Shadowspear', zone: 'battlefield' },
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_heroic', cardName: 'Heroic Intervention', zone: 'hand' },
        { id: 'p1_wrath', cardName: 'Wrath of God', zone: 'hand' },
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
          { id: 'p2_tyrant', cardName: 'Carnage Tyrant', zone: 'battlefield' },
          { id: 'p2_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_spear', effectId: 't5_shadowspear_strip' },
      pass(), // strip Hexproof + Indestructible from opponent's board
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_heroic' },
      pass(), // Heroic Intervention grants your board Indestructible!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_wrath' },
      pass(), // Wrath of God wipes ONLY opponent's board!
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
      pass(), // Elder Gargaroth attack trigger
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Akroma 6)
      pass(), // -> combat_damage (Elder Gargaroth 6 -> exact 12 lethal!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-24',
    title: 'Bait the Blue Mage',
    difficulty: 'hard',
    theme: 'Counterspell Baiting & Multi-Opponent Trample Split',
    summary: 'The Blue Control Mage holds two untapped Islands and Counterspell while Pod Rival waits at 8 life. Jamming Overrun straight into open blue mana loses the game.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Lightning Bolt FIRST to bait out Counterspell, THEN safely resolve Overrun and Giant Growth on Watchwolf—and split your tramplers cleanly across both opponents!',
    explanation:
      'Casting Overrun first walks straight into Counterspell. Instead, tap your Mountain to cast Lightning Bolt as bait: the Blue Control Mage taps both Islands to counter it. With the blue mage tapped out, cast Overrun ({2}{G}{G}{G}) and Giant Growth ({G}) on Watchwolf (making it 9/9 Trample!). Split your attackers: Elder Gargaroth (9/9 Trample) + Steel Leaf Champion (8/7 Trample, unblockable by 0-power Wall of Omens!) deal exact 13 to the Blue Control Mage, while 9/9 Trample Watchwolf crushes Savannah Lions (2/1) for exact 8 trample lethal on Pod Rival.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Forest', 6, 'p1_for'),
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 13,
        cards: [
          ...lands('Island', 2, 'p2_isl'),
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 8,
        cards: [{ id: 'p3_lions', cardName: 'Savannah Lions', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // pass priority -> opponent responds with Counterspell!
      pass(), // resolve Counterspell (counters Lightning Bolt; opponent tapped out!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_overrun' },
      pass(), // resolve Overrun (+3/+3 Trample!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_wolf' }] },
      pass(), // resolve Giant Growth -> Watchwolf 9/9 Trample!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_gargaroth', defendingPlayerId: P2 },
          { attackerId: 'p1_slc', defendingPlayerId: P2 },
          { attackerId: 'p1_wolf', defendingPlayerId: P3 },
        ],
      },
      pass(), // Elder Gargaroth attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (p2: 13 exact, p3: 8 exact -> BOTH DEAD!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-25',
    title: 'Free Guardianship Counterwar',
    difficulty: 'hard',
    theme: '5-Spell Commander Counterwar + Veyran Magecraft + Fiery Emancipation',
    summary: 'The Blue Control Mage holds FOUR untapped Islands with BOTH Counterspell AND Negate in hand! Win a 5-spell stack war where every counterspell also pumps your Commander for exact lethal.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Chandra’s Ignition targeting your Commander Veyran. When they Counterspell it, fight back with FREE Fierce Guardianship ({0} because you control your Commander!). When they Negate THAT, fire Swan Song ({U})—all three of your spells trigger Veyran’s magecraft TWICE each, pushing Veyran to 8/8 × Fiery Emancipation = 24!',
    explanation:
      'Tap Sol Ring and your three Mountains to cast Chandra’s Ignition ({3}{R}{R}) targeting Commander Veyran, Voice of Duality (+2/+2 Magecraft). Opponent casts Counterspell—answer it with FREE Fierce Guardianship ({0} via your Commander, +2/+2 Magecraft!). Opponent fires Negate at Fierce Guardianship—answer THAT with Swan Song ({U}, +2/+2 Magecraft!). Swan Song counters Negate, Fierce Guardianship counters Counterspell, and Chandra’s Ignition resolves on an 8/8 Veyran tripled by Fiery Emancipation for exact 24 lethal straight past Avacyn!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_veyran', cardName: 'Veyran, Voice of Duality', zone: 'battlefield', isCommander: true },
        { id: 'p1_emanc', cardName: 'Fiery Emancipation', zone: 'battlefield' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_fg', cardName: 'Fierce Guardianship', zone: 'hand' },
        { id: 'p1_swan', cardName: 'Swan Song', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 24,
        cards: [
          ...lands('Island', 4, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
          { id: 'p2_neg', cardName: 'Negate', zone: 'hand' },
        ],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_veyran' }] },
      pass(), // pass priority -> opponent responds with Counterspell (stk_4_p2_cs) and passes priority back!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_fg',
        targets: [{ type: 'stack', stackItemId: 'stk_4_p2_cs' }],
      },
      pass(), // pass priority -> opponent responds with Negate (stk_8_p2_neg) and passes priority back!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_swan',
        targets: [{ type: 'stack', stackItemId: 'stk_8_p2_neg' }],
      },
      pass(), // Veyran trigger #1 (3/3)
      pass(), // Veyran trigger #2 (4/4)
      pass(), // Swan Song counters Negate!
      pass(), // Veyran trigger #3 (5/5)
      pass(), // Veyran trigger #4 (6/6)
      pass(), // Fierce Guardianship counters Counterspell!
      pass(), // Veyran trigger #5 (7/7)
      pass(), // Veyran trigger #6 (8/8!)
      pass(), // Chandra's Ignition resolves on 8/8 Veyran × 3 = exact 24 lethal!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-26',
    title: 'The 51-Life Razor’s Edge',
    difficulty: 'hard',
    theme: 'Self-Pump Swords to Plowshares + Aetherflux Reservoir Math',
    summary: 'Your opponent sits at 50 life behind Avacyn while you sit at 35 life with Aetherflux Reservoir. Activating Reservoir at 50 life kills YOU—find a way to cross 51!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Swords to Plowshares gives life equal to the exiled creature’s power! Pump YOUR OWN Elder Gargaroth with Giant Growth and Brute Force BEFORE exiling it with your own Swords to Plowshares—then fire Aetherflux Reservoir at 51+ life!',
    explanation:
      'Exiling Avacyn would heal your opponent out of range, and exiling Elder Gargaroth unpumped leaves you below 51 life (where activating Aetherflux Reservoir kills you!). Instead, cast Lotus Petal ({0}, +1 Reservoir life), cast Giant Growth ({G}) on YOUR OWN Elder Gargaroth (6/6 -> 9/9), cast Brute Force ({R}) on Elder Gargaroth (9/9 -> 12/12), and THEN cast Swords to Plowshares ({W}) targeting your own 12/12 Elder Gargaroth! You gain 12 life plus Reservoir’s triggers to cross 51 life—now pay 50 life into Aetherflux Reservoir, survive on a razor’s edge, and obliterate your 50-life opponent!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 35,
      cards: [
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_res', cardName: 'Aetherflux Reservoir', zone: 'battlefield' },
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'hand' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 50,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
      pass(), // Reservoir trigger (+1 -> 36)
      pass(), // resolve Lotus Petal
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_gargaroth' }] },
      pass(), // Reservoir trigger
      pass(), // resolve Giant Growth (9/9)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_gargaroth' }] },
      pass(), // Reservoir trigger
      pass(), // resolve Brute Force (12/12)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stp', targets: [{ type: 'card', instanceId: 'p1_gargaroth' }] },
      pass(), // Reservoir trigger
      pass(), // resolve Swords on 12/12 Gargaroth (+12 life -> 51+ life!)
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_res',
        effectId: 'ext_act:2',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // resolve 50-damage laser -> exact 50 lethal while surviving!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-27',
    title: 'Snap Your Own Merchant',
    difficulty: 'hard',
    theme: 'High Tide + Self-Snap ETB Reuse + Devotion Boost',
    summary: 'Gray Merchant of Asphodel is already sitting on your battlefield while two opponents wait at 9 life behind Avacyn and Elder Gargaroth.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Don’t bounce an opposing blocker! Cast High Tide, then cast Snap targeting YOUR OWN Gray Merchant of Asphodel to return it to hand AND untap two supercharged Islands—then deploy Vampire Nighthawk before recasting Gray Merchant!',
    explanation:
      'Tap one Island to cast High Tide so Islands tap for {U}{U}. Tap Island #2 ({U}{U}) to cast Snap targeting YOUR OWN Gray Merchant of Asphodel—returning Gary to hand while untapping two Islands! Tap all three Islands ({U}x6) and cast Dark Ritual ({B} -> {B}{B}{B}). Cast Vampire Nighthawk ({1}{B}{B}) FIRST to add two black devotion pips (raising devotion from 7 to 9 alongside Bolas’s Citadel and The Meathook Massacre!), then recast Gray Merchant of Asphodel ({3}{B}{B}) to drain exact 9 life from both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 3, 'p1_isl'),
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'battlefield' },
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'battlefield' },
        { id: 'p1_ht', cardName: 'High Tide', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_nighthawk', cardName: 'Vampire Nighthawk', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 9,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ht' },
      pass(), // resolve High Tide
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' }, // +UU
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_snap',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // resolve Snap -> Gary back to hand + untaps 2 Islands!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_3' }, // 6U in pool!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // +3B
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_nighthawk' },
      pass(), // resolve Vampire Nighthawk (adds 2B devotion!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gary' },
      pass(), // resolve Gary -> ETB on stack
      pass(), // resolve Gary ETB (devotion 9 -> both opps die at exact 0!)
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // CATEGORY 6: POISON, PROLIFERATE & COUNTER-DOUBLING MASTERY (hard-28 to hard-29)
  // =========================================================================
  {
    id: 'hard-28',
    title: 'Vorinclex’s Phyrexian Contagion',
    difficulty: 'hard',
    theme: 'Vorinclex Poison & Proliferate Doubling + Flux Channeler',
    summary: 'All three Commander opponents sit untouched at 40 life and ZERO poison counters. Cast your counter doubler first and infect the entire table from 0 to 10 in one turn!',
    objective: 'Win via 10 Poison Counters on all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Vorinclex, Monstrous Raider FIRST, then cast Prologue to Phyresis BEFORE Contentious Plan! Vorinclex doubles every poison counter and every Proliferate from +1 to +2 (0 -> 2 -> 4 -> 6 -> 8 -> 10)!',
    explanation:
      'Tap Sol Ring and four Forests to cast Vorinclex, Monstrous Raider ({4}{G}{G}) FIRST so every poison placement and every Proliferate adds +2 instead of +1! Now cast Prologue to Phyresis ({1}{U}): Flux Channeler’s cast trigger resolves while opponents have 0 poison (adding 0), then Prologue resolves doubled by Vorinclex (0 -> 2). Next cast Infectious Inquiry ({2}{B}): Flux Channeler’s Proliferate is doubled (2 -> 4), then Infectious Inquiry resolves doubled (4 -> 6). Finally, cast Contentious Plan ({1}{U}): Flux Channeler’s Proliferate is doubled (6 -> 8) and Contentious Plan’s Proliferate is doubled (8 -> exact 10 poison on all three opponents!).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Forest', 4, 'p1_for'),
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Island', 4, 'p1_isl'),
        { id: 'p1_flux', cardName: 'Flux Channeler', zone: 'battlefield' },
        { id: 'p1_vorinclex', cardName: 'Vorinclex, Monstrous Raider', zone: 'hand' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_inquiry', cardName: 'Infectious Inquiry', zone: 'hand' },
        { id: 'p1_cplan', cardName: 'Contentious Plan', zone: 'hand' },
        ...Array.from({ length: 6 }, (_, i) => ({
          id: `p1_lib_${i + 1}`,
          cardName: 'Island',
          zone: 'library' as const,
        })),
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 0,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 40,
        poison: 0,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 40,
        poison: 0,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_vorinclex' },
      pass(), // resolve Vorinclex
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // Flux Channeler proliferate #1 (opps at 0 poison -> 0)
      pass(), // Prologue resolves (+2 poison -> 2!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_inquiry' },
      pass(), // Flux Channeler proliferate #2 doubled (2 -> 4!)
      pass(), // Infectious Inquiry resolves (+2 poison -> 6!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cplan' },
      pass(), // Flux Channeler proliferate #3 doubled (6 -> 8!)
      pass(), // Contentious Plan proliferate doubled (8 -> exact 10 POISON ON ALL 3 OPPONENTS!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'hard-29',
    title: 'Thrummingbird’s Double Contagion',
    difficulty: 'hard',
    theme: 'Zero-to-Ten Poison Sequencing (Prologue + Flux Channeler + Inexorable Tide + Double Strike Thrummingbird)',
    summary: 'Your opponent sits completely healthy at 40 life and 0 poison behind a Reach Elder Gargaroth. Order your first poison counter BEFORE your proliferate engines and double up Thrummingbird in the air!',
    objective: 'Win via 10 Poison Counters this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Casting Unsummon or Temur Battle Rage BEFORE Prologue to Phyresis wastes your Flux Channeler and Inexorable Tide triggers on 0 poison! Cast Prologue FIRST, bounce Elder Gargaroth with Unsummon, give Thrummingbird Double Strike with Temur Battle Rage, cast Contentious Plan, then fly over for TWO combat-damage proliferate hits!',
    explanation:
      'Cast Prologue to Phyresis ({1}{U}) FIRST so your opponent actually holds a poison counter (0 -> 1) before any other proliferate trigger resolves! Next cast Unsummon ({U}) bouncing Reach-blocker Elder Gargaroth (Flux Channeler + Inexorable Tide proliferate 1 -> 3), cast Temur Battle Rage ({1}{R}) targeting Thrummingbird to grant Double Strike (proliferating 3 -> 5), and cast Contentious Plan ({1}{U}) (Flux Channeler + Inexorable Tide + Contentious Plan proliferate 5 -> 8!). Enter combat and attack unblocked with flying Double-Strike Thrummingbird: First Strike combat damage proliferates 8 -> 9, and regular combat damage proliferates 9 -> exact 10 poison lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 5, 'p1_isl'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_flux', cardName: 'Flux Channeler', zone: 'battlefield' },
        { id: 'p1_tide', cardName: 'Inexorable Tide', zone: 'battlefield' },
        { id: 'p1_bird', cardName: 'Thrummingbird', zone: 'battlefield' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_tbr', cardName: 'Temur Battle Rage', zone: 'hand' },
        { id: 'p1_cplan', cardName: 'Contentious Plan', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 0,
        cards: [
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // Tide/Flux trigger #1 (0 -> 0)
      pass(), // Tide/Flux trigger #2 (0 -> 0)
      pass(), // Prologue resolves (0 -> 1 poison!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_unsummon', targets: [{ type: 'card', instanceId: 'p2_gargaroth' }] },
      pass(), // proliferate (1 -> 2)
      pass(), // proliferate (2 -> 3)
      pass(), // Unsummon bounces Elder Gargaroth!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tbr', targets: [{ type: 'card', instanceId: 'p1_bird' }] },
      pass(), // proliferate (3 -> 4)
      pass(), // proliferate (4 -> 5)
      pass(), // Temur Battle Rage grants Thrummingbird Double Strike!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cplan' },
      pass(), // proliferate (5 -> 6)
      pass(), // proliferate (6 -> 7)
      pass(), // Contentious Plan proliferates (7 -> 8!)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_bird', defendingPlayerId: P2 }],
      },
      pass(), // -> declare_blockers (unblocked flyer!)
      pass(), // -> first_strike_damage -> Thrummingbird triggers!
      pass(), // resolve Thrummingbird proliferate #1 (8 -> 9!)
      pass(), // -> combat_damage -> Thrummingbird triggers!
      pass(), // resolve Thrummingbird proliferate #2 (9 -> exact 10 poison lethal!)
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // CATEGORY 7: MULTI-OPPONENT POD & COMBAT-MATH MASTERCLASSES (hard-30 to hard-33)
  // =========================================================================
  {
    id: 'hard-30',
    title: 'Sword & Assault Endless Combat',
    difficulty: 'hard',
    theme: 'Sword of Feast and Famine Protection + Untap + Karlach Extra Combat',
    summary: 'Two opponents stand at 14 life each behind color-coded walls, and you have just enough mana for ONE combat—unless Sword of Feast and Famine untaps your lands!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Sword of Feast and Famine grants Protection from Black and Green—so Table Boss’s Elder Gargaroth and Vampire Nighthawk CANNOT block Karlach! Equip Sword + activate Sunhome (Double Strike lasts until end of turn!) -> kill Table Boss in Combat 1 while untapping ALL your lands -> spend a freshly untapped Plains in Combat 2 on Path to Exile to finish Pod Rival!',
    explanation:
      'Equip Sword of Feast and Famine ({2}) to Karlach, Fury of Avernus (making her 7/6 Protection from Black & Green) and activate Sunhome, Fortress of the Legion ({2}{R}{W}) to give Karlach Double Strike until end of turn—using all 6 of your lands! In Combat 1, attack Table Boss with Karlach: neither Green Elder Gargaroth nor Black Vampire Nighthawk can block! Karlach triggers an extra combat, hits for 7 + 7 = exact 14 lethal, AND Sword of Feast and Famine untaps ALL six of your lands! At the start of Combat 2, spend a freshly untapped Plains to exile Pod Rival’s Wall of Omens with Path to Exile—Karlach still has Double Strike until end of turn and swings for another 7 + 7 = exact 14 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Plains', 3, 'p1_pln'),
        { id: 'p1_sunhome', cardName: 'Sunhome, Fortress of the Legion', zone: 'battlefield' },
        { id: 'p1_karlach', cardName: 'Karlach, Fury of Avernus', zone: 'battlefield' },
        { id: 'p1_sword', cardName: 'Sword of Feast and Famine', zone: 'battlefield' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 14,
        cards: [{ id: 'p3_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sword',
        effectId: 'ext_kw:equip:3',
        targets: [{ type: 'card', instanceId: 'p1_karlach' }],
      },
      pass(), // equip Sword (+2/+2 Prot B/G -> 7/6)
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sunhome',
        effectId: 'ext_act:2',
        targets: [{ type: 'card', instanceId: 'p1_karlach' }],
      },
      pass(), // Sunhome grants Double Strike!
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_karlach', defendingPlayerId: P2 }],
      },
      pass(), // Karlach attack trigger -> untaps Karlach + queues Extra Combat #2!
      pass(), // -> declare_blockers #1 (Green & Black blockers CANNOT block!)
      pass(), // -> first_strike_damage #1 (7 dmg -> Sword trigger on stack!)
      pass(), // resolve Sword trigger -> ALL LANDS UNTAP!
      pass(), // -> combat_damage #1 (7 dmg -> p2 DEAD! + Sword trigger!)
      pass(), // resolve Sword trigger -> ALL LANDS UNTAP!
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p3_wall' }] },
      pass(), // exile Wall of Omens with freshly untapped Plains!
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_karlach', defendingPlayerId: P3 }],
      },
      pass(), // Karlach trigger
      pass(), // -> declare_blockers #2
      pass(), // -> first_strike_damage #2 (7 dmg)
      pass(), // Sword trigger
      pass(), // -> combat_damage #2 (7 dmg -> p3 DEAD at exact 0!)
    ],
    maxStepsHint: 6,
  },

  {
    id: 'hard-31',
    title: 'Chandra’s Lifelink Ignition',
    difficulty: 'hard',
    theme: 'Ghalta Cost-Reduction Pump + Lifelink Chandra’s Ignition + Aetherflux Reservoir',
    summary: 'You sit at just 14 life—nowhere near enough to fire Aetherflux Reservoir—and Ghalta is stuck in hand at 7 total power on board while three opponents tower at 15, 15, and 50 life!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Giant Growth on Elder Gargaroth FIRST to push your board’s power from 7 to 10—discounting Ghalta, Primal Hunger all the way to {G}{G}! Then cast Ghalta, equip Loxodon Warhammer (15/12 Lifelink), cast Chandra’s Ignition to surge past 100 life, and fire Aetherflux Reservoir at the 50-life Boss!',
    explanation:
      'With only 7 power on board (Elder Gargaroth 6 + Llanowar Elves 1), Ghalta costs {3}{G}{G}—too expensive! Cast Giant Growth ({G}) on Elder Gargaroth first to hit 10 total power, discounting Ghalta, Primal Hunger all the way down to {G}{G}. Cast Ghalta ({G}{G}), spend {3} to equip Loxodon Warhammer onto Ghalta (15/12 Lifelink!), then cast Chandra’s Ignition ({3}{R}{R}) targeting Ghalta: it wipes both 15-life opponents and every other creature while surging your life total past 120! Activate Aetherflux Reservoir paying 50 life to finish the 50-life Boss and sweep the entire 4-player pod.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Forest', 4, 'p1_for'),
        ...lands('Mountain', 5, 'p1_mtn'),
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_llano', cardName: 'Llanowar Elves', zone: 'battlefield' },
        { id: 'p1_res', cardName: 'Aetherflux Reservoir', zone: 'battlefield' },
        { id: 'p1_hammer', cardName: 'Loxodon Warhammer', zone: 'battlefield' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_ghalta', cardName: 'Ghalta, Primal Hunger', zone: 'hand' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 15,
        cards: [{ id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 15,
        cards: [{ id: 'p3_bears', cardName: 'Grizzly Bears', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 50,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_gargaroth' }] },
      pass(), // Reservoir trigger
      pass(), // Giant Growth -> total power now 10 -> Ghalta costs GG!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ghalta' },
      pass(), // Reservoir trigger
      pass(), // resolve Ghalta (12/12)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_hammer',
        effectId: 'ext_kw:equip:2',
        targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
      },
      pass(), // equip Loxodon Warhammer -> Ghalta 15/12 Lifelink!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_ignition',
        targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
      },
      pass(), // Reservoir trigger
      pass(), // Chandra's Ignition deals 15 to everything -> p2 & p3 die, p1 surges past 120 life!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_res',
        effectId: 'ext_act:2',
        targets: [{ type: 'player', playerId: P4 }],
      },
      pass(), // Aetherflux Reservoir lasers Pod Schemer for 50 -> FULL POD WIPED!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'hard-32',
    title: 'Three Paths to Victory',
    difficulty: 'hard',
    theme: '4-Player Pod Triple Wincon (21 Commander + 10 Poison + 0 Life)',
    summary: 'Three Commander opponents—each vulnerable to a completely different rule of Magic! Eliminate one by 21 Commander Damage, one by 10 Poison, and one by 0 Life in a single turn.',
    objective: 'Eliminate all three opponents via three different win conditions this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Bolt Table Boss’s Vampire Nighthawk and Giant Growth your Commander Lyra to 8/8 (13 + 8 = 21 Commander Damage!). Make Thrummingbird unblockable with Slip Through Space so it flies right past Pod Rival’s Reach Elder Gargaroth to proliferate (8 -> 9, then Contentious Plan hits 10!). Finally burn out Pod Schemer with Boros Charm (mode 1: 4 damage) + Shock (2 damage)!',
    explanation:
      'Cast Lightning Bolt ({R}) destroying Table Boss’s flying Vampire Nighthawk, Giant Growth ({G}) pumping your Commander Lyra Dawnbringer to 8/8, and Slip Through Space ({U}) making Thrummingbird unblockable past Pod Rival’s Reach Elder Gargaroth. In combat, send Lyra at Table Boss (13 + 8 = exact 21 Commander Damage!) and Thrummingbird at Pod Rival (combat damage triggers Proliferate: 8 -> 9!). In postcombat main, cast Contentious Plan ({1}{U}) to proliferate Pod Rival to exact 10 Poison, and finish Pod Schemer at 6 life with Boros Charm (4) + Shock (2)—winning via all three distinct Commander kill conditions in one turn!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 3, 'p1_isl'),
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield', isCommander: true },
        { id: 'p1_bird', cardName: 'Thrummingbird', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_slip', cardName: 'Slip Through Space', zone: 'hand' },
        { id: 'p1_cplan', cardName: 'Contentious Plan', zone: 'hand' },
        { id: 'p1_charm', cardName: 'Boros Charm', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 38,
        commanderDamageTaken: { p1_lyra: 13 },
        cards: [{ id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 40,
        poison: 8,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 6,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_nighthawk' }] },
      pass(), // kill Nighthawk
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_lyra' }] },
      pass(), // Lyra -> 8/8
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p1_bird' }] },
      pass(), // Thrummingbird unblockable past Reach Elder Gargaroth!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_lyra', defendingPlayerId: P2 },
          { attackerId: 'p1_bird', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Lyra deals 8 -> p2 21 Commander Damage DEAD!)
      pass(), // -> combat_damage (Thrummingbird deals 1 -> Proliferate trigger on stack!)
      pass(), // resolve Thrummingbird trigger (p3: 8 -> 9 poison!)
      pass(), // -> end_of_combat
      pass(), // -> postcombat_main
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cplan' },
      pass(), // Contentious Plan proliferates p3 -> 10 POISON DEAD!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_charm',
        chosenModes: [0],
        targets: [{ type: 'player', playerId: P4 }],
      },
      pass(), // Boros Charm deals 4 (p4: 6 -> 2)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'player', playerId: P4 }] },
      pass(), // Shock deals 2 -> p4 0 LIFE DEAD! ALL 3 KILLED BY 3 DIFFERENT RULES!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'hard-33',
    title: 'Warleader’s Stolen Triple Assault',
    difficulty: 'hard',
    theme: 'CR 800.4a Elimination Order + Aurelia & Isshin Triple Combat',
    summary: 'Under Commander multiplayer rules (CR 800.4a), eliminating Table Boss too early causes their stolen Zetalpa, Primal Dawn to leave the game immediately—sequence your three Vigilance combats to survive the rule!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Steal Table Boss’s vigilant Indestructible Zetalpa with Act of Treason and pump Zetalpa (Double Strike = +6 per combat!) with Brute Force. In Combats 1 & 2, send Aurelia + Isshin at Table Boss (keeping them alive at 17!) while Zetalpa crushes Pod Rival’s Vampire Nighthawk and eliminates Pod Rival FIRST—leaving both vigilant flyers ready to finish Table Boss in Combat 3!',
    explanation:
      'Cast Act of Treason ({2}{R}) stealing Table Boss’s Zetalpa, Primal Dawn (4/8 Flying, Double Strike, Vigilance, Trample, Indestructible) and cast Brute Force ({R}) pumping Zetalpa to 7/11 (14 damage per combat!). Under Commander’s CR 800.4a, killing Table Boss before Combat 3 removes their owned Zetalpa from your battlefield! Instead: in Combat 1 send Aurelia (3) + Isshin (3) at Table Boss (29 -> 23) and Zetalpa (7/11 DS Trample) at Pod Rival (kills Deathtouch Vampire Nighthawk in First Strike and tramples 4 + 7 = 11 -> 14), while Isshin doubles Aurelia’s attack trigger to untap Isshin and queue Combats 2 and 3. In Combat 2 send Aurelia + Isshin at Table Boss (23 -> 17, keeping them alive!) and Zetalpa at Pod Rival (14 -> 0 DEAD!). Now Isshin is tapped, but both Aurelia and stolen Zetalpa stayed untapped via Vigilance—send both at Table Boss in Combat 3 for 3 + 14 = exact 17 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 4, 'p1_mtn'),
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'battlefield' },
        { id: 'p1_isshin', cardName: 'Isshin, Two Heavens as One', zone: 'battlefield' },
        { id: 'p1_treason', cardName: 'Act of Treason', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 29,
        cards: [{ id: 'p2_zetalpa', cardName: 'Zetalpa, Primal Dawn', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 25,
        cards: [{ id: 'p3_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_treason', targets: [{ type: 'card', instanceId: 'p2_zetalpa' }] },
      pass(), // steal Zetalpa with haste!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p2_zetalpa' }] },
      pass(), // Zetalpa -> 7/11 Flying Double Strike Vigilance Trample Indestructible!
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p1_isshin', defendingPlayerId: P2 },
          { attackerId: 'p2_zetalpa', defendingPlayerId: P3 },
        ],
      },
      pass(), // Aurelia trigger #1 -> untaps Isshin + queues Combat #2
      pass(), // Aurelia trigger #2 (Isshin!) -> queues Combat #3
      pass(), // -> declare_blockers #1 (Nighthawk blocks Zetalpa!)
      pass(), // -> first_strike_damage #1 (Zetalpa kills Nighthawk, tramples 4 -> p3: 21!)
      pass(), // -> combat_damage #1 (Aurelia+Isshin: p2 29->23, Zetalpa: p3 21->14!)
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p1_isshin', defendingPlayerId: P2 },
          { attackerId: 'p2_zetalpa', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers #2
      pass(), // -> first_strike_damage #2 (Zetalpa deals 7 -> p3: 7)
      pass(), // -> combat_damage #2 (p2: 23->17 STILL ALIVE!, Zetalpa deals 7 -> p3: 0 DEAD!)
      pass(), // -> end_of_combat #2
      pass(), // -> beginning_of_combat #3
      pass(), // -> declare_attackers #3
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'p2_zetalpa', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers #3
      pass(), // -> first_strike_damage #3 (Zetalpa deals 7 -> p2: 10)
      pass(), // -> combat_damage #3 (Aurelia 3 + Zetalpa 7 = 10 -> p2: 0 EXACT LETHAL!)
    ],
    maxStepsHint: 5,
  },
];
