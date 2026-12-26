import type { GameAction, PuzzleCardPlacement, PuzzleDefinition } from '@/types';

const P1 = 'p1';
const P2 = 'p2';
const P3 = 'p3';
const P4 = 'p4';

const pass = (playerId = P1): GameAction => ({ type: 'PASS_PRIORITY', playerId });

function lands(
  cardName: string,
  count: number,
  idPrefix: string,
  tapped = false
): PuzzleCardPlacement[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${idPrefix}_${i + 1}`,
    cardName,
    zone: 'battlefield' as const,
    tapped,
  }));
}

/**
 * 17 handcrafted, engine-verified Brutal "Win This Turn" Commander puzzles (`brutal-01` to `brutal-17`).
 * Organized across 3 brutal tiers:
 * - Category 1 (`brutal-01` to `brutal-06`): Counterspell Baiting & Stack Wars
 * - Category 2 (`brutal-07` to `brutal-11`): Self-Targeting, Symmetric Stax & Rules Jujitsu
 * - Category 3 (`brutal-12` to `brutal-17`): Brutal 4-Player Multi-Opponent Math
 */
export const BRUTAL_PUZZLES_CORE: PuzzleDefinition[] = [
  // =========================================================================
  // CATEGORY 1: COUNTERSPELL BAITING & STACK WARS (brutal-01 to brutal-06)
  // =========================================================================
  {
    id: 'brutal-01',
    title: 'The Sixth Grave',
    difficulty: 'brutal',
    theme: 'Baiting An Offer You Can’t Refuse for Treasures + Threshold',
    summary:
      'Two opponents sit at 10 life behind massive walls while one holds a lone untapped Island. Your graveyard has five cards and your mana comes up two short.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Don’t cast Dark Ritual into open blue mana! Bait An Offer You Can’t Refuse with your 1-mana red instant so the counterspell both fills your 6th graveyard slot AND hands you two Treasures—unlocking Threshold on Cabal Ritual for an exact X=10 Exsanguinate.',
    explanation:
      'Cast Lightning Bolt ({R}) first. The Blue Control Mage taps their Island to cast An Offer You Can’t Refuse, countering Lightning Bolt (graveyard: 5 → 6) and creating TWO Treasure tokens under your control! Now with blue mana spent, cast Dark Ritual ({B} → {B}{B}{B}, graveyard: 7 — Threshold active!), cast Cabal Ritual ({1}{B} → {B}{B}{B}{B}{B}), tap your remaining Swamps and Sol Ring, crack both Treasures, and fire Exsanguinate for X=10 ({10}{B}{B}) to eliminate both opponents at exact 0.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Shock', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy3', cardName: 'Unsummon', zone: 'graveyard' },
        { id: 'p1_gy4', cardName: 'Giant Growth', zone: 'graveyard' },
        { id: 'p1_gy5', cardName: 'Preordain', zone: 'graveyard' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_sign', cardName: 'Sign in Blood', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 10,
        cards: [
          ...lands('Island', 1, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_offer', cardName: "An Offer You Can't Refuse", zone: 'hand' },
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
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // P2 casts An Offer You Can't Refuse!
      pass(), // Offer resolves -> counters Bolt (GY=6) and spawns 2 Treasures!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // Dark Ritual resolves (+3B, GY=7 -> Threshold!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' },
      pass(), // Cabal Ritual resolves (+5B!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'rtok_6_6_8_0',
        effectId: 'ext_act:1',
        manaColorChoice: 'B',
      },
      pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'rtok_6_6_9_1',
        effectId: 'ext_act:1',
        manaColorChoice: 'B',
      },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 10 },
      pass(), // Exsanguinate X=10 -> both opponents die at exact 0!
    ],
    maxStepsHint: 7,
  },

  {
    id: 'brutal-02',
    title: 'Wall of Five Islands',
    difficulty: 'brutal',
    theme: 'Grand Abolisher Lock vs. Triple Noncreature Countermagic',
    summary:
      'Your opponent sits at 12 life behind Avacyn with five untapped Islands and a stacked blue grip. Fighting a stack war directly is hopeless.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Your opponent holds Negate, Swan Song, and An Offer You Can’t Refuse—every single one counters only noncreature spells! Deploy Grand Abolisher FIRST to silence them for the entire turn, then assemble Exquisite Blood + Lightning Bolt with Vito.',
    explanation:
      'Attempting to fight through three live noncreature counterspells with your lone Swan Song decoy fails immediately. Instead, tap both Plains to cast Grand Abolisher ({W}{W}): as a creature spell, none of Negate, Swan Song, or An Offer You Can’t Refuse can even target it! Once Grand Abolisher lands, opponents cannot cast spells for the rest of your turn. Now safely cast Dark Ritual ({B} → {B}{B}{B}), tap Sol Ring to cast Exquisite Blood ({4}{B}), and fire Lightning Bolt ({R}) at your opponent—triggering the Vito, Thorn of the Dusk Rose + Exquisite Blood drain loop for exact lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_vito', cardName: 'Vito, Thorn of the Dusk Rose', zone: 'battlefield' },
        { id: 'p1_abolisher', cardName: 'Grand Abolisher', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_eb', cardName: 'Exquisite Blood', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_swan', cardName: 'Swan Song', zone: 'hand' },
        { id: 'p1_bond', cardName: 'Sanguine Bond', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 12,
        cards: [
          ...lands('Island', 5, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_neg', cardName: 'Negate', zone: 'hand' },
          { id: 'p2_swan', cardName: 'Swan Song', zone: 'hand' },
          { id: 'p2_offer', cardName: "An Offer You Can't Refuse", zone: 'hand' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_abolisher' },
      pass(), // Grand Abolisher resolves -> P2 completely silenced for your turn!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // Dark Ritual resolves (+3B)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_eb' },
      pass(), // Exquisite Blood resolves!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // Bolt deals 3 (12->9) -> EB
      pass(), // EB (+3) -> Vito
      pass(), // Vito (-3 -> 6) -> EB
      pass(), // EB (+3) -> Vito
      pass(), // Vito (-3 -> 3) -> EB
      pass(), // EB (+3) -> Vito
      pass(), // Vito (-3 -> 0 lethal!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-03',
    title: 'Crimson Stack War',
    difficulty: 'brutal',
    theme: 'Deflecting Swat vs. Uncounterable Dovin’s Veto + Reverberate Counterwar',
    summary:
      'One opponent sits at 20 life behind Avacyn with open white-blue mana and a guarded hand, while a second waits behind Elder Gargaroth. Navigate a two-spell stack war with exact mana to resolve lethal.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'One counter-answer isn’t enough against BOTH Dovin’s Veto and Counterspell, and keeping Commander Solphim alive is essential for double damage and a free spell! Cast Chandra’s Ignition holding {R}{R}, use FREE Deflecting Swat to redirect uncounterable Dovin’s Veto onto Deflecting Swat itself, then answer their follow-up Counterspell with Reverberate.',
    explanation:
      'Tap Sol Ring and three Mountains to cast Chandra’s Ignition ({3}{R}{R}) targeting your 10/10 Gigantosaurus (leaving {R}{R} open). Azorius Arbiter responds with uncounterable Dovin’s Veto: any single-card answer fails, so cast FREE Deflecting Swat ({0} via Commander Solphim) targeting Dovin’s Veto! When Azorius Arbiter fires Counterspell at Deflecting Swat, cast Reverberate ({R}{R}) targeting Counterspell to copy it and counter their Counterspell! Deflecting Swat resolves and redirects Dovin’s Veto onto Deflecting Swat (which fizzles), allowing Chandra’s Ignition to resolve on Gigantosaurus × Solphim, Mayhem Dominus for exact 20 damage to both opponents.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Mountain', 5, 'p1_mtn'),
        {
          id: 'p1_solphim',
          cardName: 'Solphim, Mayhem Dominus',
          zone: 'battlefield',
          isCommander: true,
        },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_swat', cardName: 'Deflecting Swat', zone: 'hand' },
        { id: 'p1_reverb', cardName: 'Reverberate', zone: 'hand' },
        { id: 'p1_blasp', cardName: 'Blasphemous Act', zone: 'hand' },
        { id: 'p1_fling', cardName: 'Fling', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Azorius Arbiter',
        life: 20,
        cards: [
          ...lands('Plains', 1, 'p2_pln'),
          ...lands('Island', 3, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_veto', cardName: "Dovin's Veto", zone: 'hand' },
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 20,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_ignition',
        targets: [{ type: 'card', instanceId: 'p1_giga' }],
      },
      pass(), // P2 casts Dovin's Veto (stk_4_p2_veto) and passes priority back to P1!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_swat',
        targets: [{ type: 'stack', stackItemId: 'stk_4_p2_veto' }],
      },
      pass(), // P2 responds to Deflecting Swat with Counterspell (stk_9_p2_cs)!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_reverb',
        targets: [{ type: 'stack', stackItemId: 'stk_9_p2_cs' }],
      },
      pass(), // Reverberate resolves -> puts Copy of Counterspell targeting P2's Counterspell on stack!
      pass(), // Copy of Counterspell counters P2's Counterspell!
      pass(), // Deflecting Swat resolves -> redirects Dovin's Veto onto Deflecting Swat!
      pass(), // Dovin's Veto fizzles (Deflecting Swat already left stack)!
      pass(), // Chandra's Ignition resolves (10 * 2 = 20 to both -> BOTH DEAD!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-04',
    title: 'Twin Shadows on the Stack',
    difficulty: 'brutal',
    theme: 'Mid-Stack Fierce Guardianship + Responding to Own Twinflame with Dualcaster Mage',
    summary:
      'Two opponents sit at 20 life behind Avacyn and Elder Gargaroth while open blue mana guards the stack. You hold only five Mountains—enough for one exact sequence.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Don’t waste a Mountain baiting with Shock, and make sure Negate is countered first so Twinflame isn’t stopped! Cast Twinflame, counter Negate with FREE Fierce Guardianship, let Fierce Guardianship resolve while Twinflame is still on the stack, THEN respond to your own Twinflame by flashing Dualcaster Mage!',
    explanation:
      'Baiting with Shock leaves only 4 Mountains—not enough for both Twinflame ({1}{R}) and Dualcaster Mage ({1}{R}{R}). Instead: (1) Cast Twinflame ({1}{R}) targeting Gray Merchant and pass priority so Blue Control Mage taps out for Negate. (2) Counter Negate with FREE Fierce Guardianship ({0} via Commander Ayara) so Twinflame stays safe, and pass ONCE so Fierce Guardianship resolves and clears Negate while Twinflame STILL waits on the stack! (3) Now respond to your own Twinflame by flashing Dualcaster Mage ({1}{R}{R}) to copy Twinflame: two Gray Merchants enter (10 drain + 12 drain with Ayara = 22 lethal to both 20-life opponents!).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 5, 'p1_mtn'),
        {
          id: 'p1_ayara',
          cardName: 'Ayara, First of Locthwain',
          zone: 'battlefield',
          isCommander: true,
        },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'battlefield' },
        { id: 'p1_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_twin', cardName: 'Twinflame', zone: 'hand' },
        { id: 'p1_fg', cardName: 'Fierce Guardianship', zone: 'hand' },
        { id: 'p1_dual', cardName: 'Dualcaster Mage', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 20,
        cards: [
          ...lands('Island', 2, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_neg', cardName: 'Negate', zone: 'hand' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 20,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_twin',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // P2 casts Negate (stk_3_p2_neg)!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_fg',
        targets: [{ type: 'stack', stackItemId: 'stk_3_p2_neg' }],
      },
      pass(), // Fierce Guardianship resolves -> counters Negate! Twinflame STILL sits on the stack!
      // Respond to YOUR OWN Twinflame before it resolves!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dual' },
      pass(), // Dualcaster Mage resolves -> ETB on stack
      pass(), // Dualcaster ETB copies Twinflame!
      pass(), // Twinflame copy resolves -> Gary #2 enters -> Gary + Ayara triggers!
      pass(), // Ayara/Gary trigger #1
      pass(), // Ayara/Gary trigger #2 (both opps at 10!)
      pass(), // Original Twinflame resolves -> Gary #3 enters -> Gary + Ayara triggers!
      pass(), // Ayara/Gary trigger #3 (both opps DEAD!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'brutal-05',
    title: 'Empty Board, Open Island',
    difficulty: 'brutal',
    theme: 'Baiting Swan Song to Create Sacrifice Fodder for Culling the Weak',
    summary:
      'You control zero creatures while two opponents sit at 8 life behind impenetrable blockers—and one opponent leaves a single Island untapped.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Culling the Weak cannot even be cast without a creature to sacrifice, and casting Dark Ritual into Swan Song leaves you 3 mana short! Bait Swan Song with Lightning Bolt first to borrow a 2/2 Bird token, then feed that Bird to Culling the Weak.',
    explanation:
      'You have no creatures on board, so Culling the Weak is uncastable—and casting Dark Ritual first gets countered by Swan Song, leaving you short of Exsanguinate X=8. Instead, tap your Mountain to cast Lightning Bolt ({R}) at Blue Control Mage: they counter it with Swan Song, tapping out AND handing you a 2/2 Flying Bird token! Now cast Culling the Weak ({B}, sacrificing your freshly gifted Bird token for {B}{B}{B}{B}), cast Dark Ritual ({B} → {B}{B}{B}), tap Sol Ring and your remaining Swamp to hit exact 10 mana, and cast Exsanguinate for X=8 ({8}{B}{B}) to eliminate both opponents.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_cull', cardName: 'Culling the Weak', zone: 'hand' },
        { id: 'p1_dr', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 8,
        cards: [
          ...lands('Island', 1, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_swan', cardName: 'Swan Song', zone: 'hand' },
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
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // P2 casts Swan Song!
      pass(), // Swan Song counters Bolt & gives P1 a 2/2 Bird token!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cull' },
      pass(), // Culling the Weak sacrifices the Bird token -> +4B!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
      pass(), // Dark Ritual resolves (+3B -> 6B in pool!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 8 },
      pass(), // Exsanguinate X=8 -> both opponents die at exact 0!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'brutal-06',
    title: 'Self-Inflicted Windfall',
    difficulty: 'brutal',
    theme: 'Bait Counterspell + Hold-Priority Self-Offer Ramp & Threshold',
    summary:
      'Two opponents sit at 8 life behind Avacyn and Elder Gargaroth while two untapped Islands guard the stack. You hold four cards in your graveyard and come up short on mana.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'First bait out the opponent’s Counterspell with Lightning Bolt. Once they tap out, cast Mishra’s Bauble ({0}), HOLD PRIORITY, and counter YOUR OWN Bauble with your own An Offer You Can’t Refuse ({U})—turning 1 blue mana into 2 Treasures AND unlocking Threshold for Cabal Ritual!',
    explanation:
      'Tap your Mountain to cast Lightning Bolt ({R}) first so Blue Control Mage burns Counterspell and taps both Islands (graveyard: 4 → 5). Now cast Mishra’s Bauble ({0}) and HOLD PRIORITY—immediately cast your own An Offer You Can’t Refuse ({U}) targeting your own Mishra’s Bauble! Countering your own 0-mana artifact puts BOTH Mishra’s Bauble and An Offer You Can’t Refuse into your graveyard (graveyard: 5 → 7 — Threshold unlocked!) AND creates TWO Treasure tokens (net +1 mana!). Now Cabal Ritual ({1}{B}) adds {B}{B}{B}{B}{B}; crack both Treasures and tap your remaining Swamp and Sol Ring for exact 10 mana to cast Exsanguinate for X=8.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_gy1', cardName: 'Shock', zone: 'graveyard' },
        { id: 'p1_gy2', cardName: 'Opt', zone: 'graveyard' },
        { id: 'p1_gy3', cardName: 'Unsummon', zone: 'graveyard' },
        { id: 'p1_gy4', cardName: 'Giant Growth', zone: 'graveyard' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_bauble', cardName: "Mishra's Bauble", zone: 'hand' },
        { id: 'p1_offer', cardName: "An Offer You Can't Refuse", zone: 'hand' },
        { id: 'p1_cr', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Blue Control Mage',
        life: 8,
        cards: [
          ...lands('Island', 2, 'p2_isl'),
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_cs', cardName: 'Counterspell', zone: 'hand' },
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
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // P2 casts Counterspell!
      pass(), // Counterspell resolves -> P2 tapped out, GY=5!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bauble' },
      // HOLD PRIORITY! Counter your own Mishra's Bauble with An Offer You Can't Refuse!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_offer',
        targets: [{ type: 'stack', stackItemId: 'stk_7_p1_bauble' }],
      },
      pass(), // Self-Offer resolves -> GY=7 (Threshold!) + 2 Treasures!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' },
      pass(), // Cabal Ritual resolves (+5B!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'rtok_11_6_10_0',
        effectId: 'ext_act:1',
        manaColorChoice: 'B',
      },
      pass(),
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'rtok_11_6_11_1',
        effectId: 'ext_act:1',
        manaColorChoice: 'B',
      },
      pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 8 },
      pass(), // Exsanguinate X=8 -> both opponents die at exact 0!
    ],
    maxStepsHint: 6,
  },

  // =========================================================================
  // CATEGORY 2: SELF-TARGETING, SYMMETRIC STAX & RULES JUJITSU (brutal-07 to brutal-11)
  // =========================================================================
  {
    id: 'brutal-07',
    title: 'Silenced at Two Life',
    difficulty: 'brutal',
    theme: 'Nature’s Claim on Own Torpor Orb (+4 Life to Survive Reanimate) + Panharmonicon Gary',
    summary:
      'You cling to just 2 life while two opponents sit at 12 life behind Avacyn and Elder Gargaroth. A black creature waits in your graveyard, yet two separate obstacles block your win.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Your own Torpor Orb shuts off Gray Merchant’s ETB, AND Reanimate costs 5 life (lethal at 2 life!). Destroy YOUR OWN Torpor Orb with Nature’s Claim (NOT Abrade!) to both lift the ETB lock AND gain 4 life (2 → 6) so you survive Reanimate at 1 life!',
    explanation:
      'Torpor Orb is symmetric, silencing your own Gray Merchant of Asphodel. Destroying Torpor Orb with Abrade leaves you at 2 life—so casting Reanimate on 5-MV Gray Merchant drops you to -3 life and loses the game on the spot! Instead, cast Nature’s Claim ({G}) targeting YOUR OWN Torpor Orb: it destroys your own stax piece AND gives you 4 life (2 → 6)! Now cast Reanimate ({B}) targeting Gray Merchant of Asphodel in your graveyard: you lose 5 life (surviving at exact 1 life!) and Panharmonicon doubles Gary’s 6-devotion ETB: the first trigger drains 6 from each opponent and heals you for 12 (triggering Vito, Thorn of the Dusk Rose to finish Table Boss!), and the second Gary trigger drains the final 6 from Pod Rival for exact lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 2,
      cards: [
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_orb', cardName: 'Torpor Orb', zone: 'battlefield' },
        { id: 'p1_pan', cardName: 'Panharmonicon', zone: 'battlefield' },
        { id: 'p1_dreams', cardName: 'Underworld Dreams', zone: 'battlefield' },
        { id: 'p1_vito', cardName: 'Vito, Thorn of the Dusk Rose', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_abrade', cardName: 'Abrade', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 12,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_claim',
        targets: [{ type: 'card', instanceId: 'p1_orb' }],
      },
      pass(), // Nature's Claim destroys own Torpor Orb & heals P1: 2 -> 6!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_reanim',
        targets: [{ type: 'card', instanceId: 'p1_gary' }],
      },
      pass(), // Reanimate returns Gary (P1: 6 -> 1 life!) -> 2 ETB triggers!
      pass(), // Gary ETB #1 (drains 6 each -> 6, heals P1 +12 -> Vito triggers!)
      pass(), // Vito trigger
      pass(), // Gary ETB #2 (drains 6 each -> BOTH DEAD!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'brutal-08',
    title: 'The Frozen Life Total',
    difficulty: 'brutal',
    theme: 'Self-Pump + Swords to Plowshares on Own Platinum Emperion + Aetherflux Reservoir',
    summary:
      'Your opponent sits at 50 life behind Avacyn and Elder Gargaroth while you sit at 40 life with Platinum Emperion and Aetherflux Reservoir.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Platinum Emperion stops your life total from changing—meaning you can’t gain life OR pay 50 life! Pump YOUR OWN Platinum Emperion with Giant Growth first (to 11/11), then exile it with Swords to Plowshares so it leaves the battlefield just in time for you to gain 11 life (40 → 51) and fire Aetherflux Reservoir at exact 1 life.',
    explanation:
      'While Platinum Emperion is on the battlefield, CR 119.4 forbids paying 50 life to Aetherflux Reservoir and blocks every Reservoir cast-trigger lifegain. Path to Exile removes Platinum Emperion but leaves you stuck at 40 life, and exiling an unpumped 8/8 Platinum Emperion leaves you at 48 life (short of surviving a 50-life payment!). Instead, cast Giant Growth ({G}) targeting YOUR OWN Platinum Emperion (making it 11/11; Reservoir’s cast trigger resolves for 0 while Emperion is on board), then cast Swords to Plowshares ({W}) targeting your own 11/11 Platinum Emperion (Reservoir’s cast trigger again resolves for 0 while Emperion is still on board)! Under CR 608.2c, Swords exiles Platinum Emperion FIRST and THEN grants you 11 life (40 → 51 exact)! Now activate Aetherflux Reservoir paying 50 life (surviving at exact 1 life) to vaporize your 50-life opponent.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 40,
      cards: [
        ...lands('Forest', 1, 'p1_for'),
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_emperion', cardName: 'Platinum Emperion', zone: 'battlefield' },
        { id: 'p1_res', cardName: 'Aetherflux Reservoir', zone: 'battlefield' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
        { id: 'p1_elves', cardName: 'Llanowar Elves', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 50,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_gg',
        targets: [{ type: 'card', instanceId: 'p1_emperion' }],
      },
      pass(), // Reservoir trigger (+1 blocked by Emperion)
      pass(), // Giant Growth resolves -> Platinum Emperion 11/11!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_stp',
        targets: [{ type: 'card', instanceId: 'p1_emperion' }],
      },
      pass(), // Reservoir trigger (+2 blocked while Emperion still on battlefield)
      pass(), // Swords exiles Emperion FIRST, then heals P1 +11 (40 -> 51)!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_res',
        effectId: 'ext_act:2',
        targets: [{ type: 'player', playerId: P2 }],
      },
      pass(), // 50-damage laser -> exact 50 lethal!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'brutal-09',
    title: 'The Symmetrical Seal',
    difficulty: 'brutal',
    theme: 'Disenchanting Own Rest in Peace to Unlock Dies Triggers & Reanimate',
    summary:
      'Two opponents sit at 14 life behind Avacyn and Elder Gargaroth while enchantments clutter both sides of the board.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Your own Rest in Peace replaces EVERY death with exile—blanking Kokusho, Bastion of Remembrance, The Meathook Massacre, AND Reanimate! Destroy YOUR OWN Rest in Peace with Disenchant before sacrificing Kokusho.',
    explanation:
      'Sacrificing Kokusho, the Evening Star while your own Rest in Peace is in play exiles Kokusho immediately—triggering zero death abilities and leaving Reanimate without a legal target. Ignore the opponent’s Smothering Tithe decoy and cast Disenchant ({1}{W}) targeting YOUR OWN Rest in Peace! Now sacrifice Kokusho to Ashnod’s Altar: Kokusho (5), Bastion of Remembrance (1), and The Meathook Massacre (1) drain 7 from both opponents (14 → 7) and heal you well above Reanimate’s 6-life cost. Cast Reanimate ({B}) returning Kokusho from your graveyard and sacrifice it a second time for 7 more drain—wiping both opponents at exact 0.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_rip', cardName: 'Rest in Peace', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'battlefield' },
        { id: 'p1_disenchant', cardName: 'Disenchant', zone: 'hand' },
        { id: 'p1_reanim', cardName: 'Reanimate', zone: 'hand' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_tithe', cardName: 'Smothering Tithe', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 14,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_disenchant',
        targets: [{ type: 'card', instanceId: 'p1_rip' }],
      },
      pass(), // Disenchant destroys own Rest in Peace (exiling itself cleanly)!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(), pass(), // Altar + Kokusho(5) + Bastion(1) + Meathook(1) -> both at 7!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_reanim',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), // Reanimate returns Kokusho!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_altar',
        effectId: 'ashnods_altar_sac_mana',
        targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
      },
      pass(), pass(), pass(), pass(), // 7 more drain -> BOTH DEAD at exact 0!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-10',
    title: 'One Integer Between Life and Death',
    difficulty: 'brutal',
    theme: 'Exact X=5 Toxic Deluge vs. Indestructible Gisela + Double-Strike Trample Math',
    summary:
      'Your opponent sits at 11 life behind both Avacyn, Angel of Hope and Gisela, Blade of Goldnight while you cling to just 7 life with five lands.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Only ONE exact integer works for Toxic Deluge! X=4 leaves Indestructible 5/5 Gisela alive to halve all your damage; X=6 shrinks Ghalta too much (leaving your opponent at 1 life); X=7 kills you! Cast Toxic Deluge for EXACT X=5, then pair Ghalta with Temur Battle Rage.',
    explanation:
      'Avacyn gives Gisela, Blade of Goldnight Indestructible, so Murder and Lightning Bolt decoys fail. Toxic Deluge bypasses Indestructible via -X/-X, yet every wrong integer loses: X=4 leaves 5/5 Gisela alive at 1/1 to halve all your damage; X=7 kills you; and X=6 shrinks Ghalta to 6/6 and Avacyn to 2/2, trampling only 4 + 6 = 10 (1 short of 11!). Cast Toxic Deluge for EXACT X=5 (dropping you to 2 life): Indestructible 5/5 Gisela dies to 0 toughness while Avacyn shrinks to 3/3 and Ghalta shrinks to 7/7. Cast Temur Battle Rage ({1}{R}) on Ghalta and attack: in First Strike Ghalta marks 3 lethal damage on Indestructible 3/3 Avacyn and tramples 4; in Regular Combat Damage Avacyn already has lethal damage marked, so Ghalta tramples all 7 through for exact 11 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 7,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_ghalta', cardName: 'Ghalta, Primal Hunger', zone: 'battlefield' },
        { id: 'p1_deluge', cardName: 'Toxic Deluge', zone: 'hand' },
        { id: 'p1_tbr', cardName: 'Temur Battle Rage', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gisela', cardName: 'Gisela, Blade of Goldnight', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_deluge', xValue: 5 },
      pass(), // Toxic Deluge X=5 -> kills Indestructible Gisela (5/5 -> 0/0), Avacyn -> 3/3, Ghalta -> 7/7, P1 -> 2 life!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_tbr',
        targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
      },
      pass(), // Temur Battle Rage grants Ghalta Double Strike!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_ghalta', defendingPlayerId: P2 }],
      },
      pass(), // -> declare_blockers (Avacyn 3/3 blocks Ghalta 7/7 DS Trample)
      pass(), // -> first_strike_damage (3 to Avacyn, 4 trample -> P2: 7!)
      pass(), // -> combat_damage (Avacyn already has 3 marked -> 7 trample -> P2: 0 EXACT LETHAL!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'brutal-11',
    title: 'Four Mountains, Sixty-Eight Life',
    difficulty: 'brutal',
    theme: 'Self-Bolt Stuffy Doll Double-Dip + Dragon Fodder Blasphemous Act Discount',
    summary:
      'Table Boss towers at 68 life behind five defenders (your tapped Stuffy Doll is bound to Table Boss) while Pod Rival clings to 4 life—and you hold only four Mountains and zero attackers.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Dictate of the Twin Gods doubles damage BOTH going INTO Stuffy Doll AND coming OUT of Stuffy Doll (4× total!). Cast Dragon Fodder first to kill Pod Rival via Impact Tremors (and deal 4 to Table Boss) AND discount Blasphemous Act to {R}, then Bolt YOUR OWN Stuffy Doll (12 damage!) before casting Blasphemous Act (52 damage!).',
    explanation:
      'Six creatures are currently on the battlefield, so Blasphemous Act costs {2}{R}—casting it first burns 3 of your 4 Mountains and leaves one opponent alive. Shooting Lightning Bolt at Table Boss directly deals only 6 (4 + 6 + 52 = 62 < 68), and casting Shock at Stuffy Doll deals only 8 (4 + 8 + 52 = 64 < 68)! Instead: (1) Cast Dragon Fodder ({1}{R}) FIRST: two Goblins enter, triggering Impact Tremors twice (doubled by Dictate of the Twin Gods to 4 exact lethal on Pod Rival AND 4 to Table Boss: 68 → 64!) while raising total creatures from 6 → 8 so Blasphemous Act drops to {R}! (2) Cast Lightning Bolt ({R}) targeting YOUR OWN tapped Stuffy Doll: Dictate doubles 3 → 6 into Indestructible Stuffy Doll, and Stuffy Doll’s redirect doubles 6 → 12 into Table Boss (64 → 52)! (3) Cast Blasphemous Act ({R}): 13 × 2 = 26 into Stuffy Doll → 26 × 2 = 52 exact lethal to Table Boss (4 + 12 + 52 = exact 68)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 4, 'p1_mtn'),
        { id: 'p1_doll', cardName: 'Stuffy Doll', zone: 'battlefield', tapped: true },
        { id: 'p1_dictate', cardName: 'Dictate of the Twin Gods', zone: 'battlefield' },
        { id: 'p1_tremors', cardName: 'Impact Tremors', zone: 'battlefield' },
        { id: 'p1_fodder', cardName: 'Dragon Fodder', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_blasphemous', cardName: 'Blasphemous Act', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 68,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_tyrant', cardName: 'Carnage Tyrant', zone: 'battlefield' },
          { id: 'p2_thrun', cardName: 'Thrun, the Last Troll', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 4,
        cards: [{ id: 'p3_sol', cardName: 'Sol Ring', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fodder' },
      pass(), // Dragon Fodder -> 2 Goblins enter (creatures: 6->8, Blasphemous Act costs {R}!) -> 2 Impact Tremors triggers
      pass(), // Impact Tremors #1 (2 dmg each -> P3: 2, P2: 66)
      pass(), // Impact Tremors #2 (2 dmg each -> P3: 0 DEAD!, P2: 64)
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'card', instanceId: 'p1_doll' }],
      },
      pass(), // Bolt hits Stuffy Doll for 6 -> Stuffy Doll deals 12 to P2 (64 -> 52)!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_blasphemous' },
      pass(), // Blasphemous Act hits Stuffy Doll for 26 -> Stuffy Doll deals 52 to P2 (52 -> 0 EXACT LETHAL!)
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // CATEGORY 3: BRUTAL 4-PLAYER MULTI-OPPONENT MATH (brutal-12 to brutal-17)
  // =========================================================================
  {
    id: 'brutal-12',
    title: 'One Point of Venom',
    difficulty: 'brutal',
    theme: '4-Player Pod Deathtouch + Trample Math & Exact 21 Commander Split',
    summary:
      'Three Commander opponents sit behind Avacyn, Gigantosaurus, and a pair of small walls. Every single point of trample damage and every mana counts.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'A creature with BOTH Deathtouch and Trample only needs to assign 1 lethal damage per blocker—even to an Indestructible 8/8 Avacyn or 10/10 Gigantosaurus! Equip Basilisk Collar to Commander Ghalta (11 Commander Damage through Avacyn), give Questing Beast Trample + Giant Growth (8 through Gigantosaurus), and send Steel Leaf Champion + Shock at Seat 4.',
    explanation:
      'Equip Basilisk Collar ({2}) to Commander Ghalta, Primal Hunger (12/12 Trample Deathtouch): attacking Table Boss (10 Commander Damage already), Ghalta assigns just 1 damage to Indestructible 8/8 Avacyn and tramples 11 through for exact 21 Commander Damage! Cast Rancor ({G}) and Giant Growth ({G}) on Questing Beast (already has Deathtouch -> becomes 9/7 Deathtouch Trample): attacking Pod Rival (8 life), it assigns 1 to 10/10 Gigantosaurus and tramples exact 8 lethal! Finally, send Steel Leaf Champion (unblockable by power ≤ 2 Wall of Omens and Savannah Lions) at Pod Schemer (7 life → 2) and finish them with Shock ({R}).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 4, 'p1_for'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_ghalta', cardName: 'Ghalta, Primal Hunger', zone: 'battlefield', isCommander: true },
        { id: 'p1_qbeast', cardName: 'Questing Beast', zone: 'battlefield' },
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_collar', cardName: 'Basilisk Collar', zone: 'battlefield' },
        { id: 'p1_rancor', cardName: 'Rancor', zone: 'hand' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_ghalta: 10 },
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 8,
        cards: [{ id: 'p3_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 7,
        cards: [
          { id: 'p4_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p4_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_collar',
        effectId: 'ext_kw:equip:2',
        targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
      },
      pass(), // Ghalta gains Deathtouch + Lifelink!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_rancor',
        targets: [{ type: 'card', instanceId: 'p1_qbeast' }],
      },
      pass(), // Questing Beast -> 6/4 Deathtouch Trample!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_gg',
        targets: [{ type: 'card', instanceId: 'p1_qbeast' }],
      },
      pass(), // Questing Beast -> 9/7 Deathtouch Trample!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_ghalta', defendingPlayerId: P2 },
          { attackerId: 'p1_qbeast', defendingPlayerId: P3 },
          { attackerId: 'p1_slc', defendingPlayerId: P4 },
        ],
      },
      pass(), // -> declare_blockers (Avacyn blocks Ghalta, Gigantosaurus blocks Questing Beast, SLC unblocked!)
      pass(), // -> combat_damage (P2: 10+11=21 Cmd DEAD!, P3: 8 trample DEAD!, P4: 7->2!)
      pass(), // -> end_of_combat
      pass(), // -> postcombat_main
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_shock',
        targets: [{ type: 'player', playerId: P4 }],
      },
      pass(), // Shock deals 2 -> P4: 0 EXACT LETHAL!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'brutal-13',
    title: 'Two Combats, One Carrier',
    difficulty: 'brutal',
    theme: '4-Player Pod Sword of Feast and Famine Untap + Aurelia Extra Combat + Combat-Step Double Strike',
    summary:
      'Three opponents guard 7 life, 7 life, and 40 life (with 6 prior Commander damage) behind flyers and lifelinkers. You hold only three lands—every untap and attacker assignment must click.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Equip Sword of Feast and Famine to Steel Hellkite (NOT Aurelia!) and exile Seat 4’s Avacyn in Precombat Main (tapping all three lands!). In Combat 1, Steel Hellkite kills Seat 2 and untaps all three lands while Commander Aurelia hits Seat 4 for 3 (6 → 9 Cmd) and triggers Combat #2—then cast Brute Force + Temur Battle Rage on Commander Aurelia in Combat #2!',
    explanation:
      'Tap both Mountains to equip Sword of Feast and Famine ({2}) to Steel Hellkite (7/7 Flying Protection from Black & Green) and tap Plains to cast Path to Exile ({W}) on Pod Schemer’s Avacyn—leaving zero untapped lands! In Combat 1, Steel Hellkite bypasses Table Boss’s Green Hornet Queen and Black Vampire Nighthawk for exact 7 lethal AND untaps all three lands, while Commander Aurelia, the Warleader flies over to hit Pod Schemer for 3 Commander Damage (6 → 9 Cmd) and triggers strictly one extra combat phase (untapping Steel Hellkite)! In Combat 2, declare Aurelia at Pod Schemer and 7/7 Steel Hellkite at Pod Rival (over ground blockers), then spend your three freshly untapped lands on Brute Force ({R}, making Aurelia 6/7) and Temur Battle Rage ({1}{R}, giving 6/7 Aurelia Double Strike and Trample via Ferocious): Aurelia deals 6 + 6 = 12 Commander Damage (9 + 12 = exact 21!) while 7/7 Steel Hellkite finishes Pod Rival at exact 7!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Plains', 1, 'p1_pln'),
        {
          id: 'p1_aurelia',
          cardName: 'Aurelia, the Warleader',
          zone: 'battlefield',
          isCommander: true,
        },
        { id: 'p1_hellkite', cardName: 'Steel Hellkite', zone: 'battlefield' },
        { id: 'p1_sword', cardName: 'Sword of Feast and Famine', zone: 'battlefield' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
        { id: 'p1_tbr', cardName: 'Temur Battle Rage', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [
          { id: 'p2_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 7,
        cards: [
          { id: 'p3_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p3_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' },
        ],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 40,
        commanderDamageTaken: { p1_aurelia: 6 },
        cards: [{ id: 'p4_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sword',
        effectId: 'ext_kw:equip:3',
        targets: [{ type: 'card', instanceId: 'p1_hellkite' }],
      },
      pass(), // Equip Sword to Steel Hellkite (7/7 Prot B/G)
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_path',
        targets: [{ type: 'card', instanceId: 'p4_avacyn' }],
      },
      pass(), // Exile P4's Avacyn! (all 3 lands tapped!)
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_hellkite', defendingPlayerId: P2 },
          { attackerId: 'p1_aurelia', defendingPlayerId: P4 },
        ],
      },
      pass(), // Aurelia trigger -> untaps creatures + queues strictly 1 extra combat (#2)!
      pass(), // -> declare_blockers #1
      pass(), // -> combat_damage #1 (Hellkite 7 -> P2: 0 DEAD! + Sword untap; Aurelia 3 -> P4: 9 Cmd!)
      pass(), // Sword trigger -> all 3 lands untap!
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_brute',
        targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
      },
      pass(), // Brute Force -> Aurelia 6/7!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_tbr',
        targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
      },
      pass(), // Temur Battle Rage -> Aurelia 6/7 Flying Double Strike Trample!
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P4 },
          { attackerId: 'p1_hellkite', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers #2
      pass(), // -> first_strike_damage #2 (Aurelia 6 -> P4: 15 Cmd!)
      pass(), // -> combat_damage #2 (Aurelia 6 -> P4: 21 Cmd DEAD!; Hellkite 7 -> P3: 0 DEAD!)
    ],
    maxStepsHint: 6,
  },

  {
    id: 'brutal-14',
    title: 'Doubled Fire, Triple Win',
    difficulty: 'brutal',
    theme: '4-Player Pod Gisela Doubling + Exact Shock/Bolt Assignment + Poison + Commander',
    summary:
      'Three opponents sit at 40 life (8 poison), 18 life (guarded by Wurmcoil Engine), and 40 life (11 Commander damage behind two flying defenders). Every mana and removal spell has only one right seat.',
    objective: 'Eliminate all three opponents via three distinct win conditions this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Gisela doubles damage to opposing creatures too—so Shock ({R}) deals 4 damage to kill Seat 4’s Vampire Nighthawk (saving Lightning Bolt’s 6 doubled damage for Seat 3 AND saving 1 mana over Abrade!). Bounce Seat 4’s Avacyn with Unsummon, swing in the air for Commander and life pressure, then finish Seat 2 with Prologue to Phyresis + Karn’s Bastion.',
    explanation:
      'You have exact 10 lands (9 mana + Karn’s Bastion). Don’t waste Lightning Bolt on Seat 4’s 2/3 Vampire Nighthawk (leaving Shock=4 two points short on Seat 3!) or Abrade ({1}{R}, leaving you 1 mana short of Karn’s Bastion!): Gisela, Blade of Goldnight doubles Shock ({R}) from 2 to 4 damage to kill Vampire Nighthawk for 1 mana! Cast Unsummon ({U}) bouncing Seat 4’s Indestructible Avacyn. In combat: fly Akroma over Seat 3’s ground Wurmcoil Engine for 6 × 2 = 12 (18 → 6) and fly Commander Gisela unblocked into Seat 4 for 5 × 2 = 10 Commander Damage (11 + 10 = exact 21!). In Postcombat Main, cast Lightning Bolt ({R}) at Seat 3 (3 × 2 = exact 6 lethal!), cast Prologue to Phyresis ({1}{U}) giving Seat 2 their 9th poison counter, and tap your final 4 lands + Karn’s Bastion to proliferate Seat 2 to exact 10 poison!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      landPlaysRemaining: 0,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Plains', 5, 'p1_pln'),
        { id: 'p1_bastion', cardName: "Karn's Bastion", zone: 'battlefield' },
        {
          id: 'p1_gisela',
          cardName: 'Gisela, Blade of Goldnight',
          zone: 'battlefield',
          isCommander: true,
        },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_abrade', cardName: 'Abrade', zone: 'hand' },
        { id: 'p1_wrath', cardName: 'Wrath of God', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Toxic Fortress',
        life: 40,
        poison: 8,
        cards: [
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Lifelink Wall',
        life: 18,
        cards: [{ id: 'p3_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Sky Sentinel',
        life: 40,
        commanderDamageTaken: { p1_gisela: 11 },
        cards: [
          { id: 'p4_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p4_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_unsummon',
        targets: [{ type: 'card', instanceId: 'p4_avacyn' }],
      },
      pass(), // Bounce P4's Indestructible Avacyn!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_shock',
        targets: [{ type: 'card', instanceId: 'p4_nighthawk' }],
      },
      pass(), // Gisela doubles Shock to 4 -> kills P4's Vampire Nighthawk!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_akroma', defendingPlayerId: P3 },
          { attackerId: 'p1_gisela', defendingPlayerId: P4 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Akroma 12 -> P3: 6; Gisela 10 -> P4: 21 Cmd DEAD!)
      pass(), // -> combat_damage
      pass(), // -> end_of_combat
      pass(), // -> postcombat_main
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_bolt',
        targets: [{ type: 'player', playerId: P3 }],
      },
      pass(), // Gisela doubles Bolt to 6 -> P3: 0 DEAD!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // Prologue to Phyresis -> P2: 9 poison!
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_bastion',
        effectId: 'ext_act:2',
      },
      pass(), // Karn's Bastion proliferates -> P2: 10 POISON DEAD!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'brutal-15',
    title: 'Three Lands, Three Walls',
    difficulty: 'brutal',
    theme: '4-Player Pod Sword Carrier Selection + Aurelia Extra Combat + Slayers’ Stronghold',
    summary:
      'Three opponents sit at 7, 9, and 6 life behind mismatched walls while you control only three lands and an unequipped Sword of Feast and Famine.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Only ONE of your creatures can bypass BOTH Seat 2’s small blockers AND Seat 3’s green walls! Equip Sword of Feast and Famine to Steel Leaf Champion (NOT Aurelia or Elder Gargaroth!), untap all three lands in Combat 1 while Aurelia queues Combat 2, then activate Slayers’ Stronghold in Combat 2 for exact 9 lethal on Seat 3.',
    explanation:
      'Equipping Sword of Feast and Famine ({2}) to Elder Gargaroth lets Seat 2’s White Wall of Omens block and stop lethal, while equipping Aurelia leaves Seat 2 alive at 2 life. Instead, tap Plains and Mountain to equip Sword of Feast and Famine onto Steel Leaf Champion (7/6, Protection from Black & Green AND unblockable by creatures with power ≤ 2!). In Combat 1, Steel Leaf Champion bypasses Seat 2’s Wall of Omens (0/4) and Vampire Nighthawk (2/3) for exact 7 lethal while untapping all three lands, and Aurelia, the Warleader flies over Seat 4’s Gigantosaurus for 3 (6 → 3) while untapping Steel Leaf Champion and queueing strictly one extra combat phase (#2)! In Beginning of Combat #2, activate Slayers’ Stronghold ({R}{W}, {T}) using your freshly untapped lands to pump Steel Leaf Champion to 9/6: it walks past Seat 3’s green blockers for exact 9 while Aurelia finishes Seat 4 for exact 3!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_stronghold', cardName: "Slayers' Stronghold", zone: 'battlefield' },
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'battlefield' },
        { id: 'p1_sword', cardName: 'Sword of Feast and Famine', zone: 'battlefield' },
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 9,
        cards: [
          { id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p3_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
        ],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 6,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_sword',
        effectId: 'ext_kw:equip:3',
        targets: [{ type: 'card', instanceId: 'p1_slc' }],
      },
      pass(), // Equip Sword to Steel Leaf Champion (7/6 Prot B/G + unblockable by power <= 2!)
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_slc', defendingPlayerId: P2 },
          { attackerId: 'p1_aurelia', defendingPlayerId: P4 },
        ],
      },
      pass(), // Aurelia trigger -> untaps creatures + queues strictly 1 extra combat (#2)!
      pass(), // -> declare_blockers #1
      pass(), // -> combat_damage #1 (SLC 7 -> P2: 0 DEAD! + Sword untap; Aurelia 3 -> P4: 3!)
      pass(), // Sword trigger -> all 3 lands untap!
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_stronghold',
        effectId: 'ext_act:2',
        targets: [{ type: 'card', instanceId: 'p1_slc' }],
      },
      pass(), // Slayers' Stronghold pumps SLC to 9/6!
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_slc', defendingPlayerId: P3 },
          { attackerId: 'p1_aurelia', defendingPlayerId: P4 },
        ],
      },
      pass(), // -> declare_blockers #2
      pass(), // -> combat_damage #2 (SLC 9 -> P3: 0 DEAD!; Aurelia 3 -> P4: 0 DEAD!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'brutal-16',
    title: 'Swap the Tricks, Lose the Table',
    difficulty: 'brutal',
    theme: '4-Player Pod Overrun + Temur Battle Rage (First Strike Kills Wurmcoil Before Lifelink) vs. Berserk',
    summary:
      'Three opponents wait at 8, 10, and 10 life behind mismatched walls—including a 10/10 Gigantosaurus and a 6/6 Lifelink Wurmcoil Engine. Swapping your two combat tricks leaves one seat standing.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'If you put Berserk on Elder Gargaroth against Wurmcoil Engine, Wurmcoil deals 6 Lifelink damage simultaneously and saves Seat 4 at 4 life! Give Elder Gargaroth Temur Battle Rage so First Strike kills Wurmcoil BEFORE Lifelink triggers, and pair Berserk with Carnage Tyrant against Gigantosaurus.',
    explanation:
      'Cast Overrun ({2}{G}{G}{G}) so Steel Leaf Champion becomes 8/7 Trample, Elder Gargaroth becomes 9/9 Trample, and Carnage Tyrant becomes 10/9 Trample. Now assign your two combat tricks precisely: cast Berserk ({G}) on Carnage Tyrant (20/9 Trample -> tramples 20 − 10 = exact 10 lethal over Seat 3’s Gigantosaurus!), and cast Temur Battle Rage ({1}{R}) on Elder Gargaroth (9/9 Double Strike Trample -> attacking Seat 4’s 6/6 Lifelink Wurmcoil Engine, First Strike kills Wurmcoil BEFORE it can deal Lifelink damage and tramples 3, then Regular Strike deals 9 for 12 lethal! Swapping Berserk here lets Wurmcoil gain 6 life and leave Seat 4 alive at 4!). Finally, 8/7 Steel Leaf Champion bypasses Seat 2’s 0/4 Wall of Omens and 2/1 Savannah Lions for exact 8 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 6, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_slc', cardName: 'Steel Leaf Champion', zone: 'battlefield' },
        { id: 'p1_tyrant', cardName: 'Carnage Tyrant', zone: 'battlefield' },
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
        { id: 'p1_berserk', cardName: 'Berserk', zone: 'hand' },
        { id: 'p1_tbr', cardName: 'Temur Battle Rage', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 8,
        cards: [
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 10,
        cards: [{ id: 'p3_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 10,
        cards: [{ id: 'p4_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_overrun' },
      pass(), // Overrun -> +3/+3 Trample!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_berserk',
        targets: [{ type: 'card', instanceId: 'p1_tyrant' }],
      },
      pass(), // Carnage Tyrant -> 20/9 Trample!
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_tbr',
        targets: [{ type: 'card', instanceId: 'p1_gargaroth' }],
      },
      pass(), // Elder Gargaroth -> 9/9 Double Strike Trample!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_slc', defendingPlayerId: P2 },
          { attackerId: 'p1_tyrant', defendingPlayerId: P3 },
          { attackerId: 'p1_gargaroth', defendingPlayerId: P4 },
        ],
      },
      pass(), // Elder Gargaroth attack trigger
      pass(), // -> declare_blockers (Wurmcoil blocks Gargaroth, Gigantosaurus blocks Tyrant, SLC unblocked!)
      pass(), // -> first_strike_damage (Gargaroth kills Wurmcoil BEFORE Lifelink! Tramples 3 -> P4: 7! Wurmcoil dies trigger)
      pass(), // resolve Wurmcoil dies trigger
      pass(), // -> combat_damage (SLC 8 -> P2 DEAD!; Tyrant 10 trample -> P3 DEAD!; Gargaroth 9 -> P4 DEAD!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'brutal-17',
    title: 'Fourteen Three Ways',
    difficulty: 'brutal',
    theme: '4-Player Pod Equip-Before-Berserk Scaling + Aurelia Double Combat + Postcombat Fling',
    summary:
      'Three opponents wait at 40 life (7 Commander damage), 14 life (behind Reach Elder Gargaroth), and 14 life (behind Gigantosaurus). Order your scaling wrong—or spend one mana on a decoy—and the table survives.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Equip Blackblade Reforged to Commander Aurelia FIRST (+4/+4 → 7/8), THEN cast Berserk to double her to 14/8—the reverse order yields only 10 power! Don’t waste mana on Brute Force: kill Seat 2 in Combat 1 (21 Cmd), Seat 4 in Combat 2 (14 life), then Fling 14-power Aurelia past Reach Elder Gargaroth at Seat 3!',
    explanation:
      'You have exact 6 mana across Sol Ring and four lands. Order matters critically: casting Berserk before equipping Blackblade Reforged gives only 3 × 2 + 4 = 10 power (short against every seat!), and spending {R} on Brute Force leaves you 1 mana short of Fling! Instead, tap Sol Ring and one Forest to equip Blackblade Reforged ({3}) onto Commander Aurelia, the Warleader (+4/+4 from your four lands → 7/8), then tap your other Forest to cast Berserk ({G}) doubling Aurelia to 14/8 with Trample until end of turn (saving both Mountains for Fling—Berserk destroys the creature at the end step, AFTER both combats and Postcombat Main!). In Combat 1, fly over Table Boss’s Wall of Omens for 7 + 14 = exact 21 Commander Damage while triggering Combat 2. In Combat 2, fly over Pod Schemer’s ground Gigantosaurus for exact 14 lethal. Finally, in Postcombat Main, cast Fling ({1}{R}) sacrificing 14/8 Aurelia to deal exact 14 lethal straight past Pod Rival’s Reach Elder Gargaroth!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Forest', 2, 'p1_for'),
        {
          id: 'p1_aurelia',
          cardName: 'Aurelia, the Warleader',
          zone: 'battlefield',
          isCommander: true,
        },
        { id: 'p1_blackblade', cardName: 'Blackblade Reforged', zone: 'battlefield' },
        { id: 'p1_berserk', cardName: 'Berserk', zone: 'hand' },
        { id: 'p1_fling', cardName: 'Fling', zone: 'hand' },
        { id: 'p1_brute', cardName: 'Brute Force', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_aurelia: 7 },
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Pod Rival',
        life: 14,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Pod Schemer',
        life: 14,
        cards: [{ id: 'p4_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_blackblade',
        effectId: 't5_blackblade_equip',
        targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
      },
      pass(), // Equip Blackblade Reforged (+4/+4 -> Aurelia 7/8!)
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_berserk',
        targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
      },
      pass(), // Berserk doubles Aurelia (7 -> 14/8 Trample until end of turn!)
      pass(), // -> beginning_of_combat #1
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: P2 }],
      },
      pass(), // Aurelia attack trigger -> queues Combat #2!
      pass(), // -> declare_blockers #1
      pass(), // -> combat_damage #1 (Aurelia 14 -> P2: 7+14=21 Cmd DEAD!)
      pass(), // -> end_of_combat #1
      pass(), // -> beginning_of_combat #2
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: P4 }],
      },
      pass(), // -> declare_blockers #2
      pass(), // -> combat_damage #2 (Aurelia 14 -> P4: 0 DEAD!)
      pass(), // -> end_of_combat #2
      pass(), // -> postcombat_main
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_fling',
        targets: [{ type: 'player', playerId: P3 }],
      },
      pass(), // Fling sacrifices 14-power Aurelia -> P3: 0 EXACT LETHAL!
    ],
    maxStepsHint: 5,
  },
];
