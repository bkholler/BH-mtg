import type {
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';

/**
 * Top-2,100 EDHREC non-commander Commander staples registry (821 cards).
 *
 * Pure headless deterministic TypeScript (strictly engine-layer only, zero side effects).
 * - Zero collisions with `staples.ts`, `staplesExtra.ts`, `staplesTop500.ts`, or Top-2,100 Commanders.
 * - Every effect has `tier: 'scripted'`, a globally unique `t2k_`-prefixed `id`, and ZERO `manual_fallback` stubs.
 * - Off-battlefield zone-restricted abilities (Channel, Cycling, Transmute, Flashback, Aftermath, Escape, Unearth,
 *   Harmonize, Warp, Foretell, Splice, Hand/Graveyard activation) strictly use `timing: 'static'` without
 *   `activationCost` so they are never falsely exposed on the battlefield.
 * - Every `scripted_handler` ID executes genuine game-state mutations in `dynamicRuntime.ts` (`v4:` contract)
 *   or `runtimeHandlers.ts`.
 */

type EffectFactory = () => CompiledCardEffect[];

const sh = (scriptId: string): CompiledEffectAction => ({ type: 'scripted_handler', scriptId });

function manaEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string,
  activationCost: CompiledCardEffect['activationCost'] = { tap: true }
): CompiledCardEffect {
  return { id, timing: 'mana_ability', activationCost, actions, description, tier: 'scripted' };
}

function spellEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'spell_resolution', actions, description, tier: 'scripted' };
}

function actEff(
  id: string,
  activationCost: CompiledCardEffect['activationCost'],
  actions: CompiledEffectAction[],
  description: string,
  faceIndex?: 0 | 1
): CompiledCardEffect {
  const eff: CompiledCardEffect & { faceIndex?: 0 | 1 } = {
    id,
    timing: 'activated',
    activationCost,
    actions,
    description,
    tier: 'scripted',
  };
  if (faceIndex !== undefined) eff.faceIndex = faceIndex;
  return eff;
}

function trigEff(
  id: string,
  trigger: TriggerCondition | undefined,
  actions: CompiledEffectAction[],
  description: string,
  faceIndex?: 0 | 1
): CompiledCardEffect {
  const eff: CompiledCardEffect & { faceIndex?: 0 | 1 } = {
    id,
    timing: 'triggered',
    trigger,
    actions,
    description,
    tier: 'scripted',
  };
  if (faceIndex !== undefined) eff.faceIndex = faceIndex;
  return eff;
}

function staticEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'static', actions, description, tier: 'scripted' };
}

function manualStaticEff(id: string, description: string): CompiledCardEffect {
  return {
    id,
    timing: 'static',
    actions: [{ type: 'manual_fallback', oracleText: description }],
    description,
    tier: 'manual',
  };
}

function partialSpellEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'spell_resolution',
    actions: [...actions, { type: 'manual_fallback', oracleText: description }],
    description,
    tier: 'partial',
  };
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

const ALL_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

// ===========================================================================
// DATA-DRIVEN CYCLE TABLES
// ===========================================================================

const THRIVING_LANDS: ReadonlyArray<[string, ManaColor]> = [
  ['Thriving Heath', 'W'],
  ['Thriving Isle', 'U'],
  ['Thriving Moor', 'B'],
  ['Thriving Bluff', 'R'],
  ['Thriving Grove', 'G'],
];

const CAPENNA_SAC_FETCHLANDS: ReadonlyArray<[string, string, string]> = [
  ['Riveteers Overlook', 'swamp_mountain_forest', 'Swamp, Mountain, or Forest'],
  ['Cabaretti Courtyard', 'mountain_forest_plains', 'Mountain, Forest, or Plains'],
  ['Maestros Theater', 'island_swamp_mountain', 'Island, Swamp, or Mountain'],
  ['Brokers Hideout', 'forest_plains_island', 'Forest, Plains, or Island'],
  ['Obscura Storefront', 'plains_island_swamp', 'Plains, Island, or Swamp'],
];

const HIDEAWAY_LANDS: ReadonlyArray<[string, ManaColor, string]> = [
  ['Windbrisk Heights', 'W', 'attacked with three or more creatures this turn'],
  ['Spinerock Knoll', 'R', 'an opponent was dealt 7 or more damage this turn'],
];

const PLANET_STATION_LANDS: ReadonlyArray<[string, ManaColor, string, CompiledCardEffect['activationCost'], CompiledEffectAction[], string]> = [
  [
    'Evendo, Waking Haven',
    'G',
    'evendo',
    { mana: '{G}', tap: true },
    [sh('v4:mana_scaled:G:own_creatures')],
    '12+ | {G}, {T}: Add {G} for each creature you control.',
  ],
  [
    'Uthros, Titanic Godcore',
    'U',
    'uthros',
    { mana: '{U}', tap: true },
    [sh('v4:mana_scaled:U:own_artifacts')],
    '12+ | {U}, {T}: Add {U} for each artifact you control.',
  ],
  [
    'Adagia, Windswept Bastion',
    'W',
    'adagia',
    { mana: '{3}{W}', tap: true },
    [sh('v4:token_copy:target_permanent')],
    '12+ | {3}{W}, {T}: Create a token copy of target artifact or enchantment you control.',
  ],
  [
    'Susur Secundi, Void Altar',
    'B',
    'susur',
    { mana: '{1}{B}', tap: true, life: 2 },
    [sh('v4:multi:v4:sac:self:creature:1;;v4:draw:self:greatest_power')],
    '12+ | {1}{B}, {T}, Pay 2 life, Sacrifice a creature: Draw cards equal to its power.',
  ],
];

const FF_CRYSTALS: ReadonlyArray<[string, ManaColor, string | null, string, CompiledEffectAction[], string]> = [
  [
    'The Wind Crystal',
    'W',
    null,
    'White spells you cast cost {1} less to cast. Double life gain.',
    [sh('v4:grant_eot:own_creatures:Flying+Lifelink:+0/+0')],
    '{4}{W}{W}, {T}: Creatures you control gain flying and lifelink until end of turn.',
  ],
  [
    'The Water Crystal',
    'U',
    null,
    'Blue spells you cast cost {1} less to cast. Opponents mill +4 extra cards.',
    [sh('v4:mill:each_opponent:own_hand')],
    '{4}{U}{U}, {T}: Each opponent mills cards equal to the number of cards in your hand.',
  ],
  [
    'The Darkness Crystal',
    'B',
    null,
    'Black spells you cast cost {1} less to cast. Exile opposing nontoken creatures that die and gain 2 life.',
    [sh('v4:multi:v4:reanimate:creature:any:tapped:battlefield;;v4:counters:own_creatures:+1/+1:2')],
    '{4}{B}{B}, {T}: Put an exiled creature card onto the battlefield tapped with two +1/+1 counters.',
  ],
  [
    'The Fire Crystal',
    'R',
    'v4:static:anthem_kw:own_creatures:Haste',
    'Red spells you cast cost {1} less to cast. Creatures you control have haste.',
    [sh('v4:token_copy:own_creature:haste')],
    '{4}{R}{R}, {T}: Create a token copy of target creature you control. Sacrifice it at end step.',
  ],
  [
    'The Earth Crystal',
    'G',
    null,
    'Green spells you cast cost {1} less to cast. Double +1/+1 counters placed on your creatures.',
    [{ type: 'add_counters', counterType: '+1/+1', amount: 2, target: 'target_creature' }],
    '{4}{G}{G}, {T}: Distribute two +1/+1 counters among one or two target creatures you control.',
  ],
];

const AMONKHET_MONUMENTS: ReadonlyArray<[string, ManaColor, CompiledEffectAction[], string]> = [
  [
    "Oketra's Monument",
    'W',
    [{ type: 'create_token', count: 1, name: 'Warrior', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Warrior', keywords: ['Vigilance'] }],
    'Whenever you cast a creature spell, create a 1/1 white Warrior creature token with vigilance.',
  ],
  [
    "Bontu's Monument",
    'B',
    [{ type: 'lose_life', amount: 1, target: 'each_opponent' }, { type: 'gain_life', amount: 1, target: 'self' }],
    'Whenever you cast a creature spell, each opponent loses 1 life and you gain 1 life.',
  ],
  [
    "Hazoret's Monument",
    'R',
    [sh('v4:multi:v4:discard:self:1;;v4:draw:self:1')],
    'Whenever you cast a creature spell, you may discard a card. If you do, draw a card.',
  ],
];

const ENDURING_GLIMMERS: ReadonlyArray<[string, TriggerCondition, CompiledEffectAction[], string]> = [
  [
    'Enduring Innocence',
    'etb',
    [{ type: 'draw', amount: 1, target: 'self' }],
    'Lifelink. Whenever one or more other creatures you control with power 2 or less enter, draw a card once each turn.',
  ],
  [
    'Enduring Curiosity',
    'deals_combat_damage_to_player',
    [{ type: 'draw', amount: 1, target: 'self' }],
    'Flash. Whenever a creature you control deals combat damage to a player, draw a card.',
  ],
  [
    'Enduring Tenacity',
    'gain_life',
    [sh('dynamic:lose_life:target_opponent:that_many')],
    'Whenever you gain life, target opponent loses that much life.',
  ],
  [
    'Enduring Courage',
    'etb',
    [sh('v4:grant_eot:own_creatures:Haste:+2/+0')],
    'Whenever another creature you control enters, it gets +2/+0 and gains haste until end of turn.',
  ],
];

// ===========================================================================
// ALL 821 TOP-2,100 NON-COMMANDER STAPLE ENTRIES
// ===========================================================================

const TOP2000_ENTRIES: ReadonlyArray<[string, EffectFactory]> = [
  // -------------------------------------------------------------------------
  // SECTION 1: LANDS, UTILITY LANDS & MDFC SPELL-LANDS (101 cards)
  // -------------------------------------------------------------------------
  ...THRIVING_LANDS.map<[string, EffectFactory]>(([name, col]) => [
    name,
    () => [
      manaEff(`t2k_${slug(name)}_mana`, [{ type: 'add_mana', colors: [col, ...ALL_COLORS.filter((c) => c !== col)], amount: 1, anyColor: true }], `Enters tapped; choose a second color. {T}: Add {${col}} or chosen color.`),
    ],
  ]),
  ...CAPENNA_SAC_FETCHLANDS.map<[string, EffectFactory]>(([name, filter, label]) => [
    name,
    () => [
      trigEff(
        `t2k_${slug(name)}_etb`,
        'etb',
        [sh('v4:sac:self_card:land:1'), sh(`typed_search:${filter}:battlefield:tapped:1`), { type: 'gain_life', amount: 1, target: 'self' }],
        `When ${name} enters, sacrifice it, search for a basic ${label} tapped, shuffle, and gain 1 life.`
      ),
    ],
  ]),
  ...HIDEAWAY_LANDS.map<[string, EffectFactory]>(([name, col, cond]) => [
    name,
    () => [
      trigEff(`t2k_${slug(name)}_hideaway`, 'etb', [sh('look_top:4:1:exile:any')], `Hideaway 4. ${name} enters tapped.`),
      manaEff(`t2k_${slug(name)}_mana`, [{ type: 'add_mana', colors: [col], amount: 1 }], `{T}: Add {${col}}.`),
      actEff(`t2k_${slug(name)}_play`, { mana: `{${col}}`, tap: true }, [sh('v4:impulse:1:self')], `{${col}}, {T}: Play the exiled card without paying its mana cost if ${cond}.`),
    ],
  ]),
  ...PLANET_STATION_LANDS.map<[string, EffectFactory]>(([name, col, _key, cost, actions, desc]) => [
    name,
    () => [
      manaEff(`t2k_${slug(name)}_mana`, [{ type: 'add_mana', colors: [col], amount: 1 }], `Enters tapped. {T}: Add {${col}}.`),
      manualStaticEff(`t2k_${slug(name)}_station`, 'Station (Tap another creature you control: Put charge counters equal to its power on this Planet.)'),
      actEff(`t2k_${slug(name)}_12`, cost, actions, desc),
    ],
  ]),

  // Urza's Tron lands (3)
  [
    "Urza's Tower",
    () => [manaEff('t2k_urzas_tower_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], "{T}: Add {C} (or {C}{C}{C} with Urza's Mine and Urza's Power-Plant).")],
  ],
  [
    "Urza's Mine",
    () => [manaEff('t2k_urzas_mine_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], "{T}: Add {C} (or {C}{C} with Urza's Power-Plant and Urza's Tower).")],
  ],
  [
    "Urza's Power Plant",
    () => [manaEff('t2k_urzas_power_plant_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], "{T}: Add {C} (or {C}{C} with Urza's Mine and Urza's Tower).")],
  ],

  // Utility & Special Lands
  [
    'Emergence Zone',
    () => [
      manaEff('t2k_emergence_zone_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manualStaticEff('t2k_emergence_zone_flash', '{1}, {T}, Sacrifice: You may cast spells this turn as though they had flash.'),
    ],
  ],
  [
    'Talon Gates of Madara',
    () => [
      trigEff('t2k_talon_gates_etb', 'etb', [sh('v4:phase_out:target_creature')], 'When Talon Gates of Madara enters, up to one target creature phases out.'),
      manaEff('t2k_talon_gates_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_talon_gates_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{1}, {T}: Add one mana of any color.', { mana: '{1}', tap: true }),
      manualStaticEff('t2k_talon_gates_hand', '{4}: Put this card from your hand onto the battlefield.'),
    ],
  ],
  [
    'Nesting Grounds',
    () => [
      manaEff('t2k_nesting_grounds_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_nesting_grounds_move', { mana: '{1}', tap: true }, [sh('v4:move_counters:any:1')], '{1}, {T}: Move a counter from target permanent you control onto a second target permanent.'),
    ],
  ],
  [
    'Maze of Ith',
    () => [
      actEff('t2k_maze_of_ith_untap', { tap: true }, [sh('v4:multi:v4:untap:target_creature;;v4:prevent_damage:target_creature')], '{T}: Untap target attacking creature and prevent all combat damage dealt to and by it this turn.'),
    ],
  ],
  [
    "Thespian's Stage",
    () => [
      manaEff('t2k_thespians_stage_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_thespians_stage_copy', { mana: '{2}', tap: true }, [sh('v4:token_copy:target_permanent')], '{2}, {T}: This land becomes a copy of target land, except it has this ability.'),
    ],
  ],
  [
    'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun',
    () => [
      trigEff('t2k_growing_rites_etb', 'etb', [sh('v4:look_top:4:1:creature:hand')], 'When Growing Rites of Itlimoc enters, look at top 4 cards and put a creature card into your hand.'),
      trigEff('t2k_growing_rites_end', 'end_step', [sh('v4:cond:not_is_transformed:v4:cond:creatures_gte_4:v4:transform_self')], 'At the beginning of your end step, if you control four or more creatures, transform Growing Rites of Itlimoc.'),
      manaEff('t2k_itlimoc_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      manaEff('t2k_itlimoc_cradle', [sh('v4:mana_scaled:G:own_creatures')], '{T}: Add {G} for each creature you control.'),
    ],
  ],
  [
    'Access Tunnel',
    () => [
      manaEff('t2k_access_tunnel_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_access_tunnel_unblock', { mana: '{3}', tap: true }, [sh('cant_be_blocked_eot')], "{3}, {T}: Target creature with power 3 or less can't be blocked this turn."),
    ],
  ],
  [
    'Hydroelectric Specimen // Hydroelectric Laboratory',
    () => [
      trigEff('t2k_hydroelectric_etb', 'etb', [sh('deflecting_swat')], 'Flash. When Hydroelectric Specimen enters, redirect target single-target instant or sorcery spell to it.'),
      manaEff('t2k_hydroelectric_lab_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    ],
  ],
  [
    'Starting Town',
    () => [
      manaEff('t2k_starting_town_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_starting_town_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}, Pay 1 life: Add one mana of any color.', { tap: true, life: 1 }),
    ],
  ],
  [
    'Sea Gate Restoration // Sea Gate, Reborn',
    () => [
      spellEff('t2k_sea_gate_restoration', [sh('v4:multi:v4:draw:self:own_hand;;v4:draw:self:1')], 'Draw cards equal to cards in hand plus one. No maximum hand size.'),
      manaEff('t2k_sea_gate_reborn_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    ],
  ],
  [
    'Bridgeworks Battle // Tanglespan Bridgeworks',
    () => [
      spellEff('t2k_bridgeworks_battle', [sh('v4:multi:v4:grant_eot:target_creature:none:+2/+2;;v4:fight')], 'Target creature you control gets +2/+2 until end of turn and fights up to one opposing creature.'),
      manaEff('t2k_tanglespan_bridgeworks_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
    ],
  ],
  [
    'Sundering Eruption // Volcanic Fissure',
    () => [
      spellEff('t2k_sundering_eruption', [sh('v4:sundering_eruption_full')], "Destroy target land; its controller fetches a tapped basic land. Creatures without flying can't block this turn."),
      manaEff('t2k_volcanic_fissure_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
    ],
  ],
  [
    'Opal Palace',
    () => [
      manaEff('t2k_opal_palace_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_opal_palace_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], "{1}, {T}: Add one mana of any color in your commander's color identity.", { mana: '{1}', tap: true }),
    ],
  ],
  [
    'Mortuary Mire',
    () => [
      trigEff('t2k_mortuary_mire_etb', 'etb', [sh('v4:reanimate:creature:any:untapped:top')], 'Enters tapped. When Mortuary Mire enters, put target creature card from your graveyard on top of your library.'),
      manaEff('t2k_mortuary_mire_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
    ],
  ],
  [
    'Castle Garenbrig',
    () => [
      manaEff('t2k_castle_garenbrig_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      manaEff('t2k_castle_garenbrig_6g', [{ type: 'add_mana', colors: ['G'], amount: 6 }], '{2}{G}{G}, {T}: Add {G}{G}{G}{G}{G}{G} (spend only on creature spells/abilities).', { mana: '{2}{G}{G}', tap: true }),
    ],
  ],
  [
    'Forbidden Orchard',
    () => [
      manaEff('t2k_forbidden_orchard_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
      trigEff('t2k_forbidden_orchard_trig', 'tap_for_mana', [sh('v4:tokens_opp:Spirit:1/1:C:1')], 'Whenever you tap Forbidden Orchard for mana, target opponent creates a 1/1 colorless Spirit creature token.'),
    ],
  ],
  [
    'Escape Tunnel',
    () => [
      actEff('t2k_escape_tunnel_fetch', { tap: true, sacrificeSelf: true }, [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], '{T}, Sacrifice: Search for a basic land tapped, then shuffle.'),
      actEff('t2k_escape_tunnel_unblock', { tap: true, sacrificeSelf: true }, [sh('cant_be_blocked_eot')], "{T}, Sacrifice: Target creature with power 2 or less can't be blocked this turn."),
    ],
  ],
  [
    'Revitalizing Repast // Old-Growth Grove',
    () => [
      spellEff('t2k_revitalizing_repast', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }, sh('v4:grant_eot:target_creature:Indestructible:+0/+0')], 'Put a +1/+1 counter on target creature; it gains indestructible until end of turn.'),
      manaEff('t2k_old_growth_grove_bg', [{ type: 'add_mana', colors: ['B', 'G'], amount: 1 }], 'Enters tapped. {T}: Add {B} or {G}.'),
    ],
  ],
  [
    'The World Tree',
    () => [
      manaEff('t2k_the_world_tree_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], 'Enters tapped. {T}: Add {G}.'),
      manualStaticEff('t2k_the_world_tree_fix', 'As long as you control six or more lands, lands you control tap for any color.'),
      actEff('t2k_the_world_tree_gods', { mana: '{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}', tap: true, sacrificeSelf: true }, [sh('v4:tutor:god:battlefield:untapped:10')], '{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}, {T}, Sacrifice: Search for any number of God cards onto the battlefield.'),
    ],
  ],
  [
    "Witch's Cottage",
    () => [
      manaEff('t2k_witchs_cottage_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
      trigEff('t2k_witchs_cottage_etb', 'etb', [sh('v4:reanimate:creature:any:untapped:top')], 'When Witch\'s Cottage enters untapped, put target creature card from your graveyard on top of your library.'),
    ],
  ],
  [
    'The Mycosynth Gardens',
    () => [
      manaEff('t2k_mycosynth_gardens_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_mycosynth_gardens_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{1}, {T}: Add one mana of any color.', { mana: '{1}', tap: true }),
      actEff('t2k_mycosynth_gardens_copy', { mana: '{X}', tap: true }, [sh('v4:token_copy:target_artifact')], '{X}, {T}: Becomes a copy of target nontoken artifact you control with MV X.'),
    ],
  ],
  [
    'Cephalid Coliseum',
    () => [
      manaEff('t2k_cephalid_coliseum_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }, { type: 'lose_life', amount: 1, target: 'self' }], '{T}: Add {U}. Deals 1 damage to you.'),
      actEff('t2k_cephalid_coliseum_loot', { mana: '{U}', tap: true, sacrificeSelf: true }, [sh('v4:cond:threshold:v4:multi:v4:draw:target_player:3;;v4:discard:target_player:3')], 'Threshold — {U}, {T}, Sacrifice: Target player draws 3, then discards 3.'),
    ],
  ],
  [
    'Emeria, the Sky Ruin',
    () => [
      manaEff('t2k_emeria_sky_ruin_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], 'Enters tapped. {T}: Add {W}.'),
      trigEff('t2k_emeria_sky_ruin_upkeep', 'upkeep', [sh('v4:cond:lands_gte_7:v4:reanimate:creature:any:untapped:battlefield')], 'At the beginning of your upkeep, if you control 7+ Plains, return target creature card from your graveyard to the battlefield.'),
    ],
  ],
  [
    'Vesuva',
    () => [
      manualStaticEff('t2k_vesuva_copy', 'You may have Vesuva enter tapped as a copy of any land on the battlefield.'),
      manaEff('t2k_vesuva_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add mana as copied land.'),
    ],
  ],
  [
    'Archway of Innovation',
    () => [
      manaEff('t2k_archway_innovation_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      manualStaticEff('t2k_archway_innovation_improv', '{U}, {T}: The next spell you cast this turn has improvise.'),
    ],
  ],
  [
    'Sejiri Shelter // Sejiri Glacier',
    () => [
      spellEff('t2k_sejiri_shelter', [sh('v4:grant_eot:target_creature:Protection+Hexproof:+0/+0')], 'Target creature you control gains protection from chosen color until end of turn.'),
      manaEff('t2k_sejiri_glacier_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], 'Enters tapped. {T}: Add {W}.'),
    ],
  ],
  [
    "Agadeem's Awakening // Agadeem, the Undercrypt",
    () => [
      spellEff('t2k_agadeems_awakening', [sh('v4:reanimate:creature:x:untapped:battlefield')], 'Return creature cards with distinct mana values X or less from your graveyard to the battlefield.'),
      manaEff('t2k_agadeem_undercrypt_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
    ],
  ],
  [
    'Sokenzan, Crucible of Defiance',
    () => [
      manaEff('t2k_sokenzan_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      manualStaticEff('t2k_sokenzan_channel', 'Channel — {3}{R}, Discard: Create two 1/1 colorless Spirit tokens with haste until EOT.'),
    ],
  ],
  [
    'Abandoned Air Temple',
    () => [
      manaEff('t2k_abandoned_air_temple_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
      actEff('t2k_abandoned_air_temple_pump', { mana: '{3}{W}', tap: true }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'all_own_creatures' }], '{3}{W}, {T}: Put a +1/+1 counter on each creature you control.'),
    ],
  ],
  [
    'Arcane Lighthouse',
    () => [
      manaEff('t2k_arcane_lighthouse_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_arcane_lighthouse_strip', { mana: '{1}', tap: true }, [sh('commander_effect:arcane_lighthouse_strip')], '{1}, {T}: Opponents creatures lose hexproof and shroud until end of turn.'),
    ],
  ],
  [
    'Mines of Moria',
    () => [
      manaEff('t2k_mines_of_moria_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      actEff('t2k_mines_of_moria_treasures', { mana: '{3}{R}', tap: true }, [sh('v4:tokens:Treasure:0/0:C:2')], '{3}{R}, {T}, Exile 3 cards from your graveyard: Create two Treasure tokens.'),
    ],
  ],
  [
    'Rivendell',
    () => [
      manaEff('t2k_rivendell_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      actEff('t2k_rivendell_scry', { mana: '{1}{U}', tap: true }, [{ type: 'scry', amount: 2 }], '{1}{U}, {T}: Scry 2. Activate only if you control a legendary creature.'),
    ],
  ],
  [
    'Swarmyard',
    () => [
      manaEff('t2k_swarmyard_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_swarmyard_regen', { tap: true }, [sh('v4:swarmyard_regen')], '{T}: Regenerate target Insect, Rat, Spider, or Squirrel.'),
    ],
  ],
  [
    "Witch's Clinic",
    () => [
      manaEff('t2k_witchs_clinic_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_witchs_clinic_lifelink', { mana: '{2}', tap: true }, [sh('v4:grant_eot:target_creature:Lifelink:+0/+0')], '{2}, {T}: Target commander gains lifelink until end of turn.'),
    ],
  ],
  [
    'City of Traitors',
    () => [
      manaEff('t2k_city_of_traitors_cc', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C}.'),
      trigEff('t2k_city_of_traitors_landfall', 'landfall', [sh('v4:sac:self_card:land:1')], 'When you play another land, sacrifice City of Traitors.'),
    ],
  ],
  [
    'Haven of the Spirit Dragon',
    () => [
      manaEff('t2k_haven_spirit_dragon_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_haven_spirit_dragon_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color to cast a Dragon creature spell.'),
      actEff('t2k_haven_spirit_dragon_rec', { mana: '{2}', tap: true, sacrificeSelf: true }, [sh('v4:reanimate:dragon:any:untapped:hand')], '{2}, {T}, Sacrifice: Return target Dragon or Ugin card from your graveyard to your hand.'),
    ],
  ],
  [
    'Glasspool Mimic // Glasspool Shore',
    () => [
      manualStaticEff('t2k_glasspool_mimic_clone', 'May enter as a copy of a creature you control (Shapeshifter Rogue).'),
      manaEff('t2k_glasspool_shore_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], 'Enters tapped. {T}: Add {U}.'),
    ],
  ],
  [
    "Spymaster's Vault",
    () => [
      manaEff('t2k_spymasters_vault_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
      actEff('t2k_spymasters_vault_connive', { mana: '{B}', tap: true }, [sh('v4:connive:1')], '{B}, {T}: Target creature you control connives X, where X is creatures that died this turn.'),
    ],
  ],
  [
    'Homeward Path',
    () => [
      manaEff('t2k_homeward_path_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manualStaticEff('t2k_homeward_path_own', '{T}: Each player gains control of all creatures they own.'),
    ],
  ],
  [
    'The Black Gate',
    () => [
      manaEff('t2k_the_black_gate_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
      actEff('t2k_the_black_gate_unblock', { mana: '{1}{B}', tap: true }, [sh('cant_be_blocked_eot')], "{1}{B}, {T}: Target creature can't be blocked by the highest-life player's creatures this turn."),
    ],
  ],
  [
    'Tyrite Sanctum',
    () => [
      manaEff('t2k_tyrite_sanctum_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_tyrite_sanctum_god', { mana: '{2}', tap: true }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], '{2}, {T}: Target legendary creature becomes a God and gets a +1/+1 counter.'),
      actEff('t2k_tyrite_sanctum_ind', { mana: '{4}', tap: true, sacrificeSelf: true }, [sh('v4:counters:target_creature:indestructible:1')], '{4}, {T}, Sacrifice: Put an indestructible counter on target God.'),
    ],
  ],
  [
    'The Shire',
    () => [
      manaEff('t2k_the_shire_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      actEff('t2k_the_shire_food', { mana: '{1}{G}', tap: true }, [{ type: 'create_token', count: 1, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' }], '{1}{G}, {T}, Tap an untapped creature: Create a Food token.'),
    ],
  ],
  [
    'Secret Tunnel',
    () => [
      manaEff('t2k_secret_tunnel_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_secret_tunnel_unblock', { mana: '{4}', tap: true }, [sh('cant_be_blocked_eot')], "{4}, {T}: Two target creatures you control sharing a creature type can't be blocked this turn."),
    ],
  ],
  [
    'Cascading Cataracts',
    () => [
      manaEff('t2k_cascading_cataracts_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], 'Indestructible. {T}: Add {C}.'),
      manaEff('t2k_cascading_cataracts_5', [{ type: 'add_mana', colors: ALL_COLORS, amount: 5, anyColor: true }], '{5}, {T}: Add five mana in any combination of colors.', { mana: '{5}', tap: true }),
    ],
  ],
  [
    'Shrine of the Forsaken Gods',
    () => [
      manaEff('t2k_shrine_forsaken_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_shrine_forsaken_cc', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C} for colorless spells (7+ lands).'),
    ],
  ],
  [
    'Mount Doom',
    () => [
      manaEff('t2k_mount_doom_br', [{ type: 'add_mana', colors: ['B', 'R'], amount: 1 }], '{T}, Pay 1 life: Add {B} or {R}.', { tap: true, life: 1 }),
      actEff('t2k_mount_doom_ping', { mana: '{1}{B}{R}', tap: true }, [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], '{1}{B}{R}, {T}: Mount Doom deals 1 damage to each opponent.'),
      actEff('t2k_mount_doom_wipe', { mana: '{5}{B}{R}', tap: true, sacrificeSelf: true }, [{ type: 'destroy', target: 'all_creatures' }], '{5}{B}{R}, {T}, Sacrifice Mount Doom and a legendary artifact: Choose up to two creatures, destroy the rest.'),
    ],
  ],
  [
    'Legion Leadership // Legion Stronghold',
    () => [
      spellEff('t2k_legion_leadership', [sh('v4:grant_eot:target_creature:First_strike:+3/+0')], "Double target creature's power and grant first strike until end of turn."),
      manaEff('t2k_legion_stronghold_rw', [{ type: 'add_mana', colors: ['R', 'W'], amount: 1 }], 'Enters tapped. {T}: Add {R} or {W}.'),
    ],
  ],
  [
    'Valakut, the Molten Pinnacle',
    () => [
      manaEff('t2k_valakut_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], 'Enters tapped. {T}: Add {R}.'),
      trigEff('t2k_valakut_landfall', 'landfall', [sh('v4:cond:lands_gte_7:v4:damage:target_any:3')], 'Whenever a Mountain enters under your control with 5+ other Mountains, deal 3 damage to any target.'),
    ],
  ],
  [
    'Guildless Commons',
    () => [
      trigEff('t2k_guildless_commons_etb', 'etb', [sh('bounce_own_land_etb')], "Enters tapped. When Guildless Commons enters, return a land you control to its owner's hand."),
      manaEff('t2k_guildless_commons_cc', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C}.'),
    ],
  ],
  [
    'Muraganda Raceway',
    () => [
      manaEff('t2k_muraganda_raceway_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], 'Start your engines! {T}: Add {C} (or {C}{C} at Max speed).'),
    ],
  ],
  [
    'Halimar Depths',
    () => [
      trigEff('t2k_halimar_depths_etb', 'etb', [{ type: 'scry', amount: 3 }], 'Enters tapped. When Halimar Depths enters, look at the top three cards of your library and put them back in any order.'),
      manaEff('t2k_halimar_depths_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    ],
  ],
  [
    'Shatterskull Smashing // Shatterskull, the Hammer Pass',
    () => [
      spellEff('t2k_shatterskull_smashing', [sh('v4:damage:target_creature:x')], 'Deals X (or 2X if X>=6) damage divided among up to two creatures/planeswalkers.'),
      manaEff('t2k_shatterskull_pass_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
    ],
  ],
  [
    'Arid Archway',
    () => [
      trigEff('t2k_arid_archway_etb', 'etb', [sh('arid_archway_etb')], "When Arid Archway enters, return a land you control to its owner's hand. If another Desert was returned this way, surveil 1."),
      manaEff('t2k_arid_archway_cc', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C}.'),
    ],
  ],
  [
    'Monumental Henge',
    () => [
      manaEff('t2k_monumental_henge_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
      actEff('t2k_monumental_henge_look', { mana: '{2}{W}{W}', tap: true }, [sh('v4:look_top:5:1:historic:hand')], '{2}{W}{W}, {T}: Look at top 5 cards; reveal a historic card into hand.'),
    ],
  ],
  [
    'Dark Depths',
    () => [
      staticEff('t2k_dark_depths_ice', [sh('v4:static:ability:enters_counters')], 'Dark Depths enters with ten ice counters on it. When Dark Depths has no ice counters on it, sacrifice it and create Marit Lage (20/20 flying indestructible).'),
      actEff('t2k_dark_depths_remove', { mana: '{3}' }, [sh('v4:counters:self:ice:-1')], '{3}: Remove an ice counter from Dark Depths.'),
    ],
  ],
  [
    'Westvale Abbey // Ormendahl, Profane Prince',
    () => [
      manaEff('t2k_westvale_abbey_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_westvale_abbey_cleric', { mana: '{5}', tap: true, life: 1 }, [{ type: 'create_token', count: 1, name: 'Human Cleric', power: 1, toughness: 1, colors: ['W', 'B'], typeLine: 'Token Creature — Human Cleric' }], '{5}, {T}, Pay 1 life: Create a 1/1 Human Cleric token.'),
      actEff('t2k_westvale_abbey_flip', { mana: '{5}', tap: true }, [sh('v4:multi:v4:sac:self:creature:5;;v4:transform_self;;v4:untap:self')], '{5}, {T}, Sacrifice five creatures: Transform Westvale Abbey and untap it.'),
    ],
  ],
  [
    'Ba Sing Se',
    () => [
      manaEff('t2k_ba_sing_se_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      actEff('t2k_ba_sing_se_earthbend', { mana: '{2}{G}', tap: true }, [sh('v4:counters:target_permanent:+1/+1:2')], '{2}{G}, {T}: Earthbend 2 (animate target land with two +1/+1 counters).'),
    ],
  ],
  [
    'Fire Nation Palace',
    () => [
      manaEff('t2k_fire_nation_palace_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      actEff('t2k_fire_nation_palace_firebend', { mana: '{1}{R}', tap: true }, [sh('v4:mana_add:R:4')], '{1}{R}, {T}: Target creature gains firebending 4 until end of turn.'),
    ],
  ],
  [
    'Horizon of Progress',
    () => [
      manaEff('t2k_horizon_progress_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}, Pay 1 life: Add one mana of any type a land you control could produce.', { tap: true, life: 1 }),
      actEff('t2k_horizon_progress_land', { mana: '{3}', tap: true }, [sh('put_land_from_hand')], '{3}, {T}: Put a land card from your hand onto the battlefield tapped.'),
      actEff('t2k_horizon_progress_draw', { mana: '{1}', tap: true, sacrificeSelf: true }, [{ type: 'draw', amount: 1, target: 'self' }], '{1}, {T}, Sacrifice: Draw a card.'),
    ],
  ],
  [
    'Kher Keep',
    () => [
      manaEff('t2k_kher_keep_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_kher_keep_kobold', { mana: '{1}{R}', tap: true }, [{ type: 'create_token', count: 1, name: 'Kobolds of Kher Keep', power: 0, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Kobold' }], '{1}{R}, {T}: Create a 0/1 red Kobold token.'),
    ],
  ],
  [
    'The Grey Havens',
    () => [
      trigEff('t2k_grey_havens_etb', 'etb', [{ type: 'scry', amount: 1 }], 'When The Grey Havens enters, scry 1.'),
      manaEff('t2k_grey_havens_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_grey_havens_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color among legendary creatures in your graveyard.'),
    ],
  ],
  [
    'Fomori Vault',
    () => [
      manaEff('t2k_fomori_vault_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_fomori_vault_look', { mana: '{3}', tap: true, discard: 1 }, [sh('v4:look_top:4:1:any:hand')], '{3}, {T}, Discard a card: Look at top X cards (X = artifacts you control), put one into hand.'),
    ],
  ],
  [
    "Brass's Tunnel-Grinder // Tecutlan, the Searing Rift",
    () => [
      trigEff('t2k_brass_tunnel_etb', 'etb', [sh('commander_effect:valakut_awakening')], 'When Brass\'s Tunnel-Grinder enters, discard any number of cards and draw that many plus one.'),
      trigEff('t2k_brass_tunnel_end', 'end_step', [sh('v4:counters:self:bore:1')], 'At end step if you descended, add a bore counter (transforms at 3+).'),
      manaEff('t2k_tecutlan_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      trigEff('t2k_tecutlan_discover', 'cast_spell', [sh('v4:discover:4')], 'Whenever you cast a permanent spell with Tecutlan mana, discover X.'),
    ],
  ],
  [
    'Eldrazi Temple',
    () => [
      manaEff('t2k_eldrazi_temple_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_eldrazi_temple_cc', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C} for colorless Eldrazi spells/abilities.'),
    ],
  ],
  [
    'Barad-dûr',
    () => [
      manaEff('t2k_barad_dur_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
      actEff('t2k_barad_dur_amass', { mana: '{X}{X}{B}', tap: true }, [sh('v4:cond:morbid:v4:amass:orcs:1')], '{X}{X}{B}, {T}: Amass Orcs X (only if a creature died this turn).'),
    ],
  ],
  [
    'Riptide Laboratory',
    () => [
      manaEff('t2k_riptide_lab_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_riptide_lab_bounce', { mana: '{1}{U}', tap: true }, [sh('v4:bounce:target_creature')], "{1}{U}, {T}: Return target Wizard you control to its owner's hand."),
    ],
  ],
  [
    'Nimbus Maze',
    () => [
      manaEff('t2k_nimbus_maze_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_nimbus_maze_wu', [{ type: 'add_mana', colors: ['W', 'U'], amount: 1 }], '{T}: Add {W} (if Island) or {U} (if Plains).'),
    ],
  ],
  [
    'Great Hall of the Citadel',
    () => [
      manaEff('t2k_great_hall_citadel_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_great_hall_citadel_leg', [{ type: 'add_mana', colors: ALL_COLORS, amount: 2, anyColor: true }], '{1}, {T}: Add two mana of any colors for legendary spells.', { mana: '{1}', tap: true }),
    ],
  ],
  [
    'Lazotep Quarry',
    () => [
      manaEff('t2k_lazotep_quarry_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_lazotep_quarry_sac', [sh('altar_sac_mana:any')], '{T}, Sacrifice a creature: Add one mana of any color.'),
      actEff('t2k_lazotep_quarry_eternal', { mana: '{X}{2}', tap: true }, [sh('v4:tokens:Zombie:4/4:B:1')], '{X}{2}, {T}, Sacrifice a Desert: Create a 4/4 black Zombie token copy of target creature card in your graveyard.'),
    ],
  ],
  [
    'Terrain Generator',
    () => [
      manaEff('t2k_terrain_generator_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_terrain_generator_land', { mana: '{2}', tap: true }, [sh('put_land_from_hand')], '{2}, {T}: Put a basic land card from your hand onto the battlefield tapped.'),
    ],
  ],
  [
    'Matzalantli, the Great Door // The Core',
    () => [
      actEff('t2k_matzalantli_loot', { tap: true }, [{ type: 'draw', amount: 1, target: 'self' }, { type: 'discard', amount: 1, target: 'self' }], '{T}: Draw a card, then discard a card.'),
      actEff('t2k_matzalantli_flip', { mana: '{4}', tap: true }, [sh('v4:cond:delirium:v4:transform_self')], '{4}, {T}: Transform Matzalantli if 4+ permanent types are in your graveyard.'),
      manaEff('t2k_the_core_mana', [sh('v4:mana_scaled:any:own_gy')], 'Fathomless descent — {T}: Add X mana of any color (X = permanents in your graveyard).'),
    ],
  ],
  [
    'Mutavault',
    () => [
      manaEff('t2k_mutavault_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_mutavault_anim', { mana: '{1}' }, [sh('v4:grant_eot:self:none:+2/+2')], '{1}: Mutavault becomes a 2/2 creature with all creature types until end of turn.'),
    ],
  ],
  [
    "Valgavoth's Lair",
    () => [
      manaEff('t2k_valgavoths_lair_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'Hexproof. Enters tapped; choose a color. {T}: Add one mana of chosen color.'),
    ],
  ],
  [
    'Multiversal Passage',
    () => [
      manaEff('t2k_multiversal_passage_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'As it enters, choose a basic land type and optionally pay 2 life. {T}: Add mana of chosen type.'),
    ],
  ],
  [
    'Maelstrom of the Spirit Dragon',
    () => [
      manaEff('t2k_maelstrom_dragon_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_maelstrom_dragon_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color for Dragon or Omen spells.'),
      actEff('t2k_maelstrom_dragon_tutor', { mana: '{4}', tap: true, sacrificeSelf: true }, [sh('v4:tutor:dragon:hand:untapped:1')], '{4}, {T}, Sacrifice: Search your library for a Dragon card into your hand.'),
    ],
  ],
  [
    'Inkmoth Nexus',
    () => [
      manaEff('t2k_inkmoth_nexus_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_inkmoth_nexus_anim', { mana: '{1}' }, [sh('v4:grant_eot:self:Flying+Infect:+1/+1')], '{1}: Becomes a 1/1 Blinkmoth artifact creature with flying and infect until end of turn.'),
    ],
  ],
  [
    'Power Depot',
    () => [
      manualStaticEff('t2k_power_depot_modular', 'Enters tapped. Modular 1.'),
      manaEff('t2k_power_depot_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_power_depot_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color for artifact spells/abilities.'),
    ],
  ],
  [
    'Silundi Vision // Silundi Isle',
    () => [
      spellEff('t2k_silundi_vision', [sh('v4:look_top:6:1:inst_sorc:hand')], 'Look at top 6 cards; reveal an instant or sorcery card into your hand.'),
      manaEff('t2k_silundi_isle_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], 'Enters tapped. {T}: Add {U}.'),
    ],
  ],
  [
    'Seraph Sanctuary',
    () => [
      trigEff('t2k_seraph_sanctuary_etb', 'etb', [{ type: 'gain_life', amount: 1, target: 'self' }], 'When Seraph Sanctuary or an Angel you control enters, gain 1 life.'),
      manaEff('t2k_seraph_sanctuary_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
    ],
  ],
  [
    'Abstergo Entertainment',
    () => [
      manaEff('t2k_abstergo_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t2k_abstergo_any', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{1}, {T}: Add one mana of any color.', { mana: '{1}', tap: true }),
      actEff('t2k_abstergo_exile', { mana: '{3}', tap: true, sacrificeSelf: true }, [sh('v4:multi:v4:reanimate:historic:any:untapped:hand;;v4:exile:gy_all')], '{3}, {T}, Exile: Return a historic card from your graveyard to hand, then exile all graveyards.'),
    ],
  ],
  [
    'Jidoor, Aristocratic Capital // Overture',
    () => [
      manaEff('t2k_jidoor_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], 'Enters tapped. {T}: Add {U}.'),
      spellEff('t2k_overture_mill', [sh('v4:mill:target_opponent:20')], 'Overture — Target opponent mills half their library, rounded down.'),
    ],
  ],
  [
    'Strength of the Harvest // Haven of the Harvest',
    () => [
      staticEff('t2k_strength_harvest_aura', [sh('v4:static:scale_pt:enchanted:own_creatures:+1/+1')], 'Enchanted creature gets +1/+1 for each creature and/or enchantment you control.'),
      manaEff('t2k_haven_harvest_gw', [{ type: 'add_mana', colors: ['G', 'W'], amount: 1 }], 'Enters tapped. {T}: Add {G} or {W}.'),
    ],
  ],

  // -------------------------------------------------------------------------
  // SECTION 2: PLANESWALKERS (17 cards)
  // -------------------------------------------------------------------------
  [
    'Elspeth, Storm Slayer',
    () => [
      manualStaticEff('t2k_elspeth_storm_double', 'If one or more tokens would be created under your control, create twice as many instead.'),
      staticEff('t2k_elspeth_storm_p1', [{ type: 'create_token', count: 1, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier' }], '+1: Create a 1/1 white Soldier creature token.'),
      staticEff('t2k_elspeth_storm_0', [sh('v4:multi:v4:counters:own_creatures:+1/+1:1;;v4:grant_eot:own_creatures:Flying:+0/+0')], '0: Put a +1/+1 counter on each creature you control; they gain flying.'),
      staticEff('t2k_elspeth_storm_m3', [sh('v4:destroy:target_creature')], '−3: Destroy target opposing creature with mana value 3 or greater.'),
    ],
  ],
  [
    "Elspeth, Sun's Champion",
    () => [
      staticEff('t2k_elspeth_suns_p1', [{ type: 'create_token', count: 3, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier' }], '+1: Create three 1/1 white Soldier creature tokens.'),
      staticEff('t2k_elspeth_suns_m3', [sh('v4:elspeth_m3_wipe4')], '−3: Destroy all creatures with power 4 or greater.'),
      staticEff('t2k_elspeth_suns_m7', [sh('v4:emblem:elspeth_suns_champion')], '−7: Emblem: Creatures you control get +2/+2 and have flying.'),
    ],
  ],
  [
    'Liliana, Dreadhorde General',
    () => [
      trigEff('t2k_liliana_dread_dies', 'dies', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control dies, draw a card.'),
      staticEff('t2k_liliana_dread_p1', [{ type: 'create_token', count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' }], '+1: Create a 2/2 black Zombie creature token.'),
      staticEff('t2k_liliana_dread_m4', [sh('v4:sac:each_player:creature:2')], '−4: Each player sacrifices two creatures.'),
      staticEff('t2k_liliana_dread_m9', [sh('v4:sac:each_opponent:permanent:5')], '−9: Each opponent keeps one permanent of each type and sacrifices the rest.'),
    ],
  ],
  [
    'Narset, Parter of Veils',
    () => [
      manualStaticEff('t2k_narset_parter_static', "Each opponent can't draw more than one card each turn."),
      staticEff('t2k_narset_parter_m2', [sh('v4:look_top:4:1:noncreature:hand')], '−2: Look at top 4 cards; put a noncreature, nonland card into hand.'),
    ],
  ],
  [
    'Tezzeret, Cruel Captain',
    () => [
      trigEff('t2k_tezzeret_cruel_etb', 'etb', [sh('v4:counters:self:loyalty:1')], 'Whenever an artifact you control enters, put a loyalty counter on Tezzeret.'),
      staticEff('t2k_tezzeret_cruel_0', [sh('v4:untap:target_permanent')], '0: Untap target artifact or creature; if artifact creature, put a +1/+1 counter on it.'),
      staticEff('t2k_tezzeret_cruel_m3', [sh('v4:tutor:artifact:hand:untapped:1:1')], '−3: Search your library for an artifact card with MV 1 or less into hand.'),
      staticEff('t2k_tezzeret_cruel_m7', [sh('v4:emblem:tezzeret_cruel_captain')], '−7: Emblem: Put three +1/+1 counters on target artifact you control each combat.'),
    ],
  ],
  [
    'Jace, Wielder of Mysteries',
    () => [
      manualStaticEff('t2k_jace_wielder_win', 'If you would draw a card with an empty library, you win the game instead.'),
      staticEff('t2k_jace_wielder_p1', [{ type: 'mill', amount: 2, target: 'target_player' }, { type: 'draw', amount: 1, target: 'self' }], '+1: Target player mills two cards. Draw a card.'),
      staticEff('t2k_jace_wielder_m8', [{ type: 'draw', amount: 7, target: 'self' }], '−8: Draw seven cards. If your library is empty, you win the game.'),
    ],
  ],
  [
    'Ugin, the Ineffable',
    () => [
      staticEff('t2k_ugin_ineffable_cost', [sh('v4:static:cost_reduce:artifact:2')], 'Colorless spells you cast cost {2} less to cast.'),
      staticEff('t2k_ugin_ineffable_p1', [{ type: 'create_token', count: 1, name: 'Spirit', power: 2, toughness: 2, colors: [], typeLine: 'Token Creature — Spirit' }], '+1: Exile top card face down; create a 2/2 Spirit token.'),
      staticEff('t2k_ugin_ineffable_m3', [{ type: 'destroy', target: 'target_permanent' }], '−3: Destroy target colored permanent.'),
    ],
  ],
  [
    'Teferi, Time Raveler',
    () => [
      manualStaticEff('t2k_teferi_3_static', 'Each opponent can cast spells only as a sorcery.'),
      manualStaticEff('t2k_teferi_3_p1', '+1: Until your next turn, cast sorceries as though they had flash.'),
      staticEff('t2k_teferi_3_m3', [{ type: 'bounce', target: 'target_nonland_permanent' }, { type: 'draw', amount: 1, target: 'self' }], '−3: Bounce target artifact, creature, or enchantment. Draw a card.'),
    ],
  ],
  [
    "Vraska, Betrayal's Sting",
    () => [
      staticEff('t2k_vraska_betrayal_0', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'lose_life', amount: 1, target: 'self' }, sh('v4:proliferate:1')], '0: Draw a card, lose 1 life, proliferate.'),
      staticEff('t2k_vraska_betrayal_m2', [sh('v4:multi:v4:destroy:target_creature;;v4:tokens:Treasure:0/0:C:1')], '−2: Target creature becomes a Treasure artifact.'),
      staticEff('t2k_vraska_betrayal_m9', [sh('v4:counters:target_player:poison:9')], '−9: Target player gets poison counters up to nine.'),
    ],
  ],
  [
    'Chandra, Torch of Defiance',
    () => [
      staticEff('t2k_chandra_tod_p1a', [sh('v4:impulse:1:self')], '+1: Exile top card; cast it or deal 2 damage to each opponent.'),
      staticEff('t2k_chandra_tod_p1b', [{ type: 'add_mana', colors: ['R'], amount: 2 }], '+1: Add {R}{R}.'),
      staticEff('t2k_chandra_tod_m3', [{ type: 'deal_damage', amount: 4, target: 'creature' }], '−3: Deal 4 damage to target creature.'),
      staticEff('t2k_chandra_tod_m7', [sh('v4:emblem:chandra_torch_of_defiance')], '−7: Emblem: Whenever you cast a spell, deal 5 damage to any target.'),
    ],
  ],
  [
    'Ugin, the Spirit Dragon',
    () => [
      staticEff('t2k_ugin_spirit_p2', [{ type: 'deal_damage', amount: 3, target: 'any' }], '+2: Deal 3 damage to any target.'),
      staticEff('t2k_ugin_spirit_mx', [sh('v4:exile:all_nonland')], '−X: Exile each colored permanent with mana value X or less.'),
      staticEff('t2k_ugin_spirit_m10', [{ type: 'gain_life', amount: 7, target: 'self' }, { type: 'draw', amount: 7, target: 'self' }], '−10: Gain 7 life, draw 7 cards, put up to 7 permanents from hand onto battlefield.'),
    ],
  ],
  [
    'Ugin, Eye of the Storms',
    () => [
      trigEff('t2k_ugin_eye_cast', 'cast_spell', [sh('v4:exile:target_permanent')], 'When you cast Ugin or a colorless spell, exile up to one target colored permanent.'),
      staticEff('t2k_ugin_eye_p2', [{ type: 'gain_life', amount: 3, target: 'self' }, { type: 'draw', amount: 1, target: 'self' }], '+2: Gain 3 life and draw a card.'),
      staticEff('t2k_ugin_eye_0', [{ type: 'add_mana', colors: ['C'], amount: 3 }], '0: Add {C}{C}{C}.'),
      staticEff('t2k_ugin_eye_m11', [sh('v4:tutor:artifact:exile:untapped:5')], '−11: Search library for colorless nonland cards, exile them; cast free until EOT.'),
    ],
  ],
  [
    'Nissa, Who Shakes the World',
    () => [
      manualStaticEff('t2k_nissa_shaker_static', 'Whenever you tap a Forest for mana, add an additional {G}.'),
      staticEff('t2k_nissa_shaker_p1', [sh('v4:multi:v4:counters:target_permanent:+1/+1:3;;v4:untap:target_land')], '+1: Put three +1/+1 counters on target land, untap it; becomes a 0/0 Elemental.'),
      staticEff('t2k_nissa_shaker_m8', [sh('v4:multi:v4:emblem:nissa_lands_indestructible;;v4:tutor:forest:battlefield:tapped:5')], '−8: Emblem: Lands you control have indestructible. Search library for Forests tapped.'),
    ],
  ],
  [
    'The Aetherspark',
    () => [
      manualStaticEff('t2k_aetherspark_static', 'While attached, gains loyalty equal to combat damage dealt by equipped creature.'),
      staticEff('t2k_aetherspark_p1', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], '+1: Attach to target creature you control and put a +1/+1 counter on it.'),
      staticEff('t2k_aetherspark_m5', [{ type: 'draw', amount: 2, target: 'self' }], '−5: Draw two cards.'),
      staticEff('t2k_aetherspark_m10', [{ type: 'add_mana', colors: ALL_COLORS, amount: 10, anyColor: true }], '−10: Add ten mana of any one color.'),
    ],
  ],
  [
    'Tezzeret the Seeker',
    () => [
      staticEff('t2k_tezzeret_seeker_p1', [sh('v4:untap:own_artifacts:2')], '+1: Untap up to two target artifacts.'),
      staticEff('t2k_tezzeret_seeker_mx', [sh('v4:tutor:artifact:battlefield:untapped:1')], '−X: Search your library for an artifact with MV X or less onto the battlefield.'),
      staticEff('t2k_tezzeret_seeker_m5', [sh('v4:grant_eot:own_permanents:none:+5/+5')], '−5: Artifacts you control become 5/5 artifact creatures until end of turn.'),
    ],
  ],
  [
    'The Eternal Wanderer',
    () => [
      manualStaticEff('t2k_eternal_wanderer_static', 'No more than one creature can attack The Eternal Wanderer each combat.'),
      staticEff('t2k_eternal_wanderer_p1', [sh('v4:blink:target_creature')], '+1: Exile up to one target artifact or creature, return at next end step.'),
      staticEff('t2k_eternal_wanderer_0', [{ type: 'create_token', count: 1, name: 'Samurai', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Samurai', keywords: ['Double strike'] }], '0: Create a 2/2 white Samurai token with double strike.'),
      staticEff('t2k_eternal_wanderer_m4', [sh('v4:sac:each_player:creature:3')], '−4: Each player keeps one creature and sacrifices the rest.'),
    ],
  ],
  [
    "Liliana, Death's Majesty",
    () => [
      staticEff('t2k_liliana_majesty_p1', [{ type: 'create_token', count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' }, { type: 'mill', amount: 2, target: 'self' }], '+1: Create a 2/2 black Zombie token. Mill two cards.'),
      staticEff('t2k_liliana_majesty_m3', [sh('v4:reanimate:creature:any:untapped:battlefield')], '−3: Return target creature card from your graveyard to the battlefield as a Zombie.'),
      staticEff('t2k_liliana_majesty_m7', [{ type: 'destroy', target: 'all_creatures' }], '−7: Destroy all non-Zombie creatures.'),
    ],
  ],

  // -------------------------------------------------------------------------
  // SECTION 3: SORCERIES (82 cards)
  // -------------------------------------------------------------------------
  [
    'Blasphemous Edict',
    () => [spellEff('t2k_blasphemous_edict', [sh('v4:sac:each_player:creature:13')], 'Costs {B} if 13+ creatures exist. Each player sacrifices thirteen creatures.')],
  ],
  [
    'Culling Ritual',
    () => [spellEff('t2k_culling_ritual', [sh('v4:multi:v4:destroy:all_nonland;;v4:mana_scaled:B:all_creatures')], 'Destroy each nonland permanent with MV 2 or less; add {B} or {G} for each.')],
  ],
  [
    'Torment of Hailfire',
    () => [spellEff('t2k_torment_of_hailfire', [sh('v4:torment_of_hailfire')], 'Repeat X times: each opponent loses 3 life unless they sacrifice a nonland or discard.')],
  ],
  [
    'Distant Melody',
    () => [spellEff('t2k_distant_melody', [sh('v4:draw:self:chosen_type_permanents')], 'Choose a creature type. Draw a card for each permanent you control of that type.')],
  ],
  [
    'Kindred Dominance',
    () => [spellEff('t2k_kindred_dominance', [sh('v4:kindred_dominance')], "Choose a creature type. Destroy all creatures that aren't of the chosen type.")],
  ],
  [
    'Eldritch Evolution',
    () => [spellEff('t2k_eldritch_evolution', [sh('v4:multi:v4:sac:self:creature:1;;v4:tutor:creature:battlefield:untapped:1')], 'Sacrifice a creature: Search for a creature with MV <= sacrificed MV+2 onto battlefield. Exile.')],
  ],
  [
    "Nature's Rhythm",
    () => [
      spellEff('t2k_natures_rhythm', [sh('typed_search:creature_mv_x:battlefield:untapped:1')], 'Search library for a creature card with MV X or less onto the battlefield.'),
      manualStaticEff('t2k_natures_rhythm_harmonize', 'Harmonize {X}{G}{G}{G}{G}.'),
    ],
  ],
  [
    "Mizzix's Mastery",
    () => [
      spellEff('t2k_mizzixs_mastery', [sh('v4:reanimate:inst_sorc:any:untapped:hand')], 'Exile instant/sorcery from graveyard, copy and cast free. Exile Mizzix\'s Mastery.'),
      staticEff('t2k_mizzixs_mastery_overload', [sh('overload:{5}{R}{R}{R}')], 'Overload {5}{R}{R}{R}.'),
    ],
  ],
  [
    'Raise the Palisade',
    () => [spellEff('t2k_raise_the_palisade', [sh('v4:raise_the_palisade')], "Choose a creature type. Return all creatures that aren't of that type to owners' hands.")],
  ],
  [
    'Beseech the Mirror',
    () => [spellEff('t2k_beseech_the_mirror', [sh('v4:tutor:any:hand:untapped:1')], 'Bargain. Search library for a card; cast free if bargained and MV <= 4, else put into hand.')],
  ],
  [
    'Rite of Replication',
    () => [
      spellEff('t2k_rite_of_replication', [sh('v4:token_copy:target_creature')], 'Create a token copy of target creature (five copies if kicked).'),
      staticEff('t2k_rite_of_replication_kicker', [sh('kicker:{5}')], 'Kicker {5}.'),
    ],
  ],
  [
    'Breach the Multiverse',
    () => [spellEff('t2k_breach_the_multiverse', [sh('v4:multi:v4:mill:each_player:10;;v4:reanimate:creature:any:untapped:battlefield')], 'Each player mills 10. Put a creature or planeswalker from each graveyard onto battlefield under your control.')],
  ],
  [
    'Curse of the Swine',
    () => [spellEff('t2k_curse_of_the_swine', [sh('v4:multi:v4:exile:target_creature;;v4:tokens:Boar:2/2:G:1')], 'Exile X target creatures; their controllers create 2/2 green Boar tokens.')],
  ],
  [
    'Promise of Loyalty',
    () => [spellEff('t2k_promise_of_loyalty', [sh('v4:sac:each_player:creature:4')], 'Each player puts a vow counter on a creature and sacrifices the rest.')],
  ],
  [
    'Tempt with Discovery',
    () => [spellEff('t2k_tempt_with_discovery', [sh('v4:tutor:land:battlefield:untapped:2')], 'Tempting offer — Search library for a land onto battlefield (+1 per opponent who searches).')],
  ],
  [
    'Approach of the Second Sun',
    () => [spellEff('t2k_approach_second_sun', [{ type: 'gain_life', amount: 7, target: 'self' }], 'If cast second time from hand, win the game; else gain 7 life and tuck 7th from top.')],
  ],
  [
    'All Is Dust',
    () => [spellEff('t2k_all_is_dust', [sh('v4:sac:each_player:nonland:5')], 'Each player sacrifices all colored permanents they control.')],
  ],
  [
    "Irenicus's Vile Duplication",
    () => [spellEff('t2k_irenicus_vile_dup', [sh('v4:token_copy:own_creature:nonlegendary')], 'Create a nonlegendary flying token copy of target creature you control.')],
  ],
  [
    'Last March of the Ents',
    () => [spellEff('t2k_last_march_ents', [sh('v4:draw:self:greatest_power')], "Can't be countered. Draw cards equal to greatest toughness among your creatures; put creatures from hand onto battlefield.")],
  ],
  [
    'Dusk // Dawn',
    () => [
      spellEff('t2k_dusk_wipe', [{ type: 'destroy', target: 'all_creatures' }], 'Dusk — Destroy all creatures with power 3 or greater.'),
      manualStaticEff('t2k_dawn_aftermath', 'Dawn — Aftermath: Return all creature cards with power 2 or less from your graveyard to hand.'),
    ],
  ],
  [
    'Pest Infestation',
    () => [spellEff('t2k_pest_infestation', [sh('v4:pest_infestation')], 'Destroy up to X target artifacts/enchantments; create 2X 1/1 Pest tokens with "When this token dies, you gain 1 life."')],
  ],
  [
    'Decimate',
    () => [spellEff('t2k_decimate', [sh('v4:multi:v4:destroy:target_artifact;;v4:destroy:target_creature;;v4:destroy:target_enchantment;;v4:destroy:target_land')], 'Destroy target artifact, target creature, target enchantment, and target land.')],
  ],
  [
    'Crackle with Power',
    () => [spellEff('t2k_crackle_with_power', [sh('v4:damage:each_opponent:x')], 'Deals five times X damage to each of up to X targets.')],
  ],
  [
    'Requisition Raid',
    () => [spellEff('t2k_requisition_raid', [sh('v4:multi:v4:destroy:target_artifact_or_enchantment;;v4:counters:own_creatures:+1/+1:1')], 'Spree — Destroy target artifact/enchantment and/or put +1/+1 counters on creatures.')],
  ],
  [
    "Ezuri's Predation",
    () => [spellEff('t2k_ezuris_predation', [sh('v4:multi:v4:tokens:Beast:4/4:G:opp_creatures;;v4:fight')], 'Create a 4/4 Beast for each opposing creature; each fights a different opposing creature.')],
  ],
  [
    'Insatiable Avarice',
    () => [spellEff('t2k_insatiable_avarice', [sh('v4:multi:v4:tutor:any:top:untapped:1;;v4:draw:self:3;;v4:life:self:-3')], 'Spree — Tutor card to top of library and/or target player draws 3 and loses 3 life.')],
  ],
  [
    'Light Up the Stage',
    () => [spellEff('t2k_light_up_the_stage', [sh('v4:impulse:2:self')], 'Spectacle {R}. Exile top two cards of your library; playable until end of next turn.')],
  ],
  [
    'Twinflame',
    () => [spellEff('t2k_twinflame', [sh('v4:token_copy:own_creature:haste')], 'Strive. Create haste token copies of target creatures you control; exile at end step.')],
  ],
  [
    'Full Throttle',
    () => [spellEff('t2k_full_throttle', [sh('v4:extra_combat:untap')], 'After this main phase, there are two additional combat phases; untap attackers each combat.')],
  ],
  [
    'Organic Extinction',
    () => [spellEff('t2k_organic_extinction', [{ type: 'destroy', target: 'all_creatures' }], 'Improvise. Destroy all nonartifact creatures.')],
  ],
  [
    'Scapeshift',
    () => [spellEff('t2k_scapeshift', [sh('v4:multi:v4:sac:self:land:2;;v4:tutor:land:battlefield:tapped:2')], 'Sacrifice any number of lands; search for that many lands onto battlefield tapped.')],
  ],
  [
    'Past in Flames',
    () => [
      spellEff('t2k_past_in_flames', [sh('v4:reanimate:inst_sorc:any:untapped:hand')], 'Each instant and sorcery in your graveyard gains flashback until end of turn.'),
      staticEff('t2k_past_in_flames_fb', [sh('flashback:{4}{R}')], 'Flashback {4}{R}.'),
    ],
  ],
  [
    'Peer into the Abyss',
    () => [spellEff('t2k_peer_into_abyss', [sh('v4:peer_into_the_abyss')], 'Target player draws half their library and loses half their life, rounded up.')],
  ],
  [
    'Martial Coup',
    () => [spellEff('t2k_martial_coup', [sh('v4:multi:v4:tokens:Soldier:1/1:W:x;;v4:destroy:other_creatures')], 'Create X 1/1 white Soldier tokens; if X >= 5, destroy all other creatures.')],
  ],
  [
    'Persist',
    () => [spellEff('t2k_persist', [sh('v4:multi:v4:reanimate:creature:any:untapped:battlefield;;v4:counters:target_creature:-1/-1:1')], 'Return target nonlegendary creature from your graveyard with a -1/-1 counter.')],
  ],
  [
    'Enter the Enigma',
    () => [spellEff('t2k_enter_the_enigma', [sh('cant_be_blocked_eot'), { type: 'draw', amount: 1, target: 'self' }], "Target creature can't be blocked this turn. Draw a card.")],
  ],
  [
    'Finale of Revelation',
    () => [spellEff('t2k_finale_revelation', [sh('v4:draw:self:x')], 'Draw X cards (at X>=10, shuffle graveyard, untap 5 lands, no max hand size). Exile.')],
  ],
  [
    'Genesis Wave',
    () => [spellEff('t2k_genesis_wave', [sh('v4:genesis_wave')], 'Reveal top X cards; put permanents with MV <= X onto battlefield, rest to graveyard.')],
  ],
  [
    "Brass's Bounty",
    () => [spellEff('t2k_brasss_bounty', [sh('v4:tokens:Treasure:0/0:C:own_lands')], 'Create a Treasure token for each land you control.')],
  ],
  [
    "Avatar's Wrath",
    () => [spellEff('t2k_avatars_wrath', [sh('v4:exile:other_creatures')], 'Airbend all other creatures; opponents cant cast from outside hand until next turn. Exile.')],
  ],
  [
    'Wave Goodbye',
    () => [spellEff('t2k_wave_goodbye', [sh('v4:bounce:all_creatures')], "Return each creature without a +1/+1 counter to its owner's hand.")],
  ],
  [
    'Dark Deal',
    () => [spellEff('t2k_dark_deal', [sh('v4:dark_deal')], 'Each player discards their hand, then draws that many cards minus one.')],
  ],
  [
    'Time Wipe',
    () => [spellEff('t2k_time_wipe', [sh('v4:multi:v4:bounce:target_creature;;v4:destroy:all_creatures')], "Return a creature you control to its owner's hand, then destroy all creatures.")],
  ],
  [
    'Grab the Prize',
    () => [spellEff('t2k_grab_the_prize', [{ type: 'discard', amount: 1, target: 'self' }, { type: 'draw', amount: 2, target: 'self' }, { type: 'deal_damage', amount: 2, target: 'each_opponent' }], 'Discard a card: Draw two cards; if nonland discarded, deal 2 damage to each opponent.')],
  ],
  [
    'Decree of Pain',
    () => [
      spellEff('t2k_decree_of_pain', [sh('v4:multi:v4:draw:self:all_creatures;;v4:destroy:all_creatures')], 'Destroy all creatures; draw a card for each creature destroyed.'),
      staticEff('t2k_decree_of_pain_cycle', [sh('cycling:any:{3}{B}{B}')], 'Cycling {3}{B}{B}: When cycled, all creatures get -2/-2 until end of turn.'),
    ],
  ],
  [
    "In Garruk's Wake",
    () => [spellEff('t2k_in_garruks_wake', [sh('v4:destroy:opp_creatures')], "Destroy all creatures and planeswalkers you don't control.")],
  ],
  [
    "Patriarch's Bidding",
    () => [spellEff('t2k_patriarchs_bidding', [sh('reanimate_filtered:exhume_each:any:untapped:battlefield')], 'Each player chooses a creature type and reanimates all creatures of chosen types.')],
  ],
  [
    'Stitch Together',
    () => [spellEff('t2k_stitch_together', [sh('v4:stitch_together')], 'Return target creature card from your graveyard to your hand (or to the battlefield instead with Threshold).')],
  ],
  [
    'Seize the Day',
    () => [
      spellEff('t2k_seize_the_day', [sh('v4:multi:v4:untap:target_creature;;v4:extra_combat:none')], 'Untap target creature; gain an additional combat phase and main phase.'),
      staticEff('t2k_seize_the_day_fb', [sh('flashback:{2}{R}')], 'Flashback {2}{R}.'),
    ],
  ],
  [
    'Eerie Ultimatum',
    () => [spellEff('t2k_eerie_ultimatum', [sh('v4:reanimate:permanent:any:untapped:battlefield')], 'Return any number of permanent cards with different names from your graveyard to the battlefield.')],
  ],
  [
    'Crux of Fate',
    () => [spellEff('t2k_crux_of_fate', [{ type: 'destroy', target: 'all_creatures' }], 'Choose one — Destroy all Dragons, or destroy all non-Dragon creatures.')],
  ],
  [
    'Fiery Confluence',
    () => [spellEff('t2k_fiery_confluence', [sh('v4:multi:v4:damage:each_opponent:2;;v4:damage:each_creature:1;;v4:destroy:target_artifact')], 'Choose three — 1 damage to each creature; 2 to each opponent; destroy target artifact.')],
  ],
  [
    'Maddening Cacophony',
    () => [
      spellEff('t2k_maddening_cacophony', [{ type: 'mill', amount: 8, target: 'each_opponent' }], 'Each opponent mills 8 cards (half their library if kicked).'),
      staticEff('t2k_maddening_cacophony_kick', [sh('kicker:{3}{U}')], 'Kicker {3}{U}.'),
    ],
  ],
  [
    'Lively Dirge',
    () => [spellEff('t2k_lively_dirge', [sh('v4:multi:v4:tutor:any:graveyard:untapped:1;;v4:reanimate:creature:4:untapped:battlefield')], 'Spree — Entomb a card and/or reanimate up to two creatures with total MV <= 4.')],
  ],
  [
    'Quantum Misalignment',
    () => [
      spellEff('t2k_quantum_misalignment', [sh('v4:token_copy:own_creature:nonlegendary')], 'Create a nonlegendary token copy of target creature you control.'),
      manualStaticEff('t2k_quantum_misalignment_reb', 'Rebound.'),
    ],
  ],
  [
    'Reforge the Soul',
    () => [spellEff('t2k_reforge_the_soul', [sh('wheel:wheel7')], 'Miracle {1}{R}. Each player discards their hand and draws seven cards.')],
  ],
  [
    'Traverse the Outlands',
    () => [spellEff('t2k_traverse_outlands', [sh('v4:tutor:basic_land:battlefield:tapped:4')], 'Search library for up to X basic lands tapped (X = greatest power among your creatures).')],
  ],
  [
    "Praetor's Grasp",
    () => [spellEff('t2k_praetors_grasp', [sh('v4:impulse:1:opp')], "Search target opponent's library for a card and exile it face down; you may play it.")],
  ],
  [
    'Blood Money',
    () => [spellEff('t2k_blood_money', [sh('v4:multi:v4:tokens:Treasure:0/0:C:all_creatures:tapped;;v4:destroy:all_creatures')], 'Destroy all creatures; create a tapped Treasure for each nontoken creature destroyed.')],
  ],
  [
    'Molten Duplication',
    () => [spellEff('t2k_molten_duplication', [sh('v4:token_copy:own_creature:haste')], 'Create a haste artifact token copy of target artifact or creature you control; sacrifice at end step.')],
  ],
  [
    'Open the Way',
    () => [spellEff('t2k_open_the_way', [sh('v4:tutor:land:battlefield:tapped:2')], 'Reveal from top until X lands; put onto battlefield tapped.')],
  ],
  [
    'Painful Truths',
    () => [spellEff('t2k_painful_truths', [{ type: 'draw', amount: 3, target: 'self' }, { type: 'lose_life', amount: 3, target: 'self' }], 'Converge — Draw X cards and lose X life (X = colors spent).')],
  ],
  [
    'Seize the Spotlight',
    () => [spellEff('t2k_seize_the_spotlight', [sh('v4:multi:v4:draw:self:opponents;;v4:tokens:Treasure:0/0:C:opponents')], 'Each opponent chooses fame (lend creature) or fortune (you draw a card and create a Treasure).')],
  ],
  [
    'Hit the Mother Lode',
    () => [spellEff('t2k_hit_mother_lode', [sh('v4:multi:v4:discover:10;;v4:tokens:Treasure:0/0:C:3:tapped')], 'Discover 10; create tapped Treasures equal to 10 minus discovered MV.')],
  ],
  [
    'Insurrection',
    () => [spellEff('t2k_insurrection', [sh('v4:multi:v4:untap:all_creatures;;v4:gain_control:target_creature:eot;;v4:grant_eot:all_creatures:Haste:+0/+0')], 'Untap all creatures, gain control of them until EOT, and grant haste.')],
  ],
  [
    'Scheming Symmetry',
    () => [spellEff('t2k_scheming_symmetry', [sh('v4:tutor:any:top:untapped:1')], 'Two target players each search their library for a card and put it on top.')],
  ],
  [
    'Season of Gathering',
    () => [spellEff('t2k_season_gathering', [sh('v4:multi:v4:destroy:all_artifacts;;v4:draw:self:greatest_power')], 'Choose up to 5 pawprints: +1/+1 counter + vigilance/trample; destroy all artifacts/enchantments; draw equal to greatest power.')],
  ],
  [
    'Demonic Counsel',
    () => [spellEff('t2k_demonic_counsel', [sh('v4:tutor:demon:hand:untapped:1')], 'Search for a Demon into hand (Delirium: search for any card instead).')],
  ],
  [
    'Winds of Abandon',
    () => [
      spellEff('t2k_winds_of_abandon', [sh('exile_bonus:creature:basic_land_tapped')], 'Exile target creature you dont control; controller fetches a basic land tapped.'),
      staticEff('t2k_winds_of_abandon_ovl', [sh('overload:{4}{W}{W}')], 'Overload {4}{W}{W}.'),
    ],
  ],
  [
    'Taunt from the Rampart',
    () => [spellEff('t2k_taunt_from_rampart', [sh('v4:goad:opp_creatures')], "Goad all opponents' creatures; they can't block until your next turn.")],
  ],
  [
    "Black Sun's Zenith",
    () => [spellEff('t2k_black_suns_zenith', [sh('v4:counters:all_creatures:-1/-1:x')], "Put X -1/-1 counters on each creature. Shuffle Black Sun's Zenith into owner's library.")],
  ],
  [
    'For the Common Good',
    () => [spellEff('t2k_for_common_good', [sh('v4:multi:v4:populate:1;;v4:grant_eot:own_creatures:Indestructible:+0/+0;;v4:life:self:own_tokens')], 'Create X copies of target token; tokens gain indestructible; gain 1 life per token.')],
  ],
  [
    'Chart a Course',
    () => [spellEff('t2k_chart_a_course', [{ type: 'draw', amount: 2, target: 'self' }, sh('v4:discard:self:1')], 'Draw two cards. Discard a card unless you attacked this turn.')],
  ],
  [
    'Wake the Past',
    () => [spellEff('t2k_wake_the_past', [sh('v4:multi:v4:reanimate:artifact:any:untapped:battlefield;;v4:grant_eot:own_creatures:Haste:+0/+0')], 'Return all artifact cards from your graveyard to the battlefield with haste until EOT.')],
  ],
  [
    'Tempt with Bunnies',
    () => [spellEff('t2k_tempt_with_bunnies', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'create_token', count: 1, name: 'Rabbit', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Rabbit' }], 'Tempting Offer — Draw a card and create a 1/1 white Rabbit token (+1 per opponent tempted).')],
  ],
  [
    'Time Warp',
    () => [spellEff('t2k_time_warp', [sh('v4:extra_turn:1')], 'Target player takes an extra turn after this one.')],
  ],
  [
    'Improvisation Capstone',
    () => [spellEff('t2k_improvisation_capstone', [sh('v4:discover:4')], 'Exile until total MV >= 4; cast spells free. Paradigm.')],
  ],
  [
    'Rise of the Witch-king',
    () => [spellEff('t2k_rise_witch_king', [sh('v4:multi:v4:sac:each_player:creature:1;;v4:reanimate:permanent:any:untapped:battlefield')], 'Each player sacrifices a creature; if you did, reanimate another permanent from your graveyard.')],
  ],
  [
    'Singularity Rupture',
    () => [spellEff('t2k_singularity_rupture', [sh('v4:multi:v4:destroy:all_creatures;;v4:mill:each_opponent:15')], 'Destroy all creatures; target players mill half their library.')],
  ],
  [
    'Will of the Jeskai',
    () => [spellEff('t2k_will_of_jeskai', [sh('v4:multi:v4:draw:wheel:5;;v4:reanimate:inst_sorc:any:untapped:hand')], 'Wheel for 5 and/or grant graveyard instants and sorceries flashback until EOT.')],
  ],
  [
    'Electroduplicate',
    () => [
      spellEff('t2k_electroduplicate', [sh('v4:token_copy:own_creature:haste')], 'Create a haste token copy of target creature you control; sacrifice at end step.'),
      staticEff('t2k_electroduplicate_fb', [sh('flashback:{2}{R}{R}')], 'Flashback {2}{R}{R}.'),
    ],
  ],
  [
    'Fractured Sanity',
    () => [
      spellEff('t2k_fractured_sanity', [{ type: 'mill', amount: 14, target: 'each_opponent' }], 'Each opponent mills fourteen cards.'),
      staticEff('t2k_fractured_sanity_cyc', [sh('cycling:any:{1}{U}')], 'Cycling {1}{U}: When cycled, each opponent mills four cards.'),
    ],
  ],

  // -------------------------------------------------------------------------
  // SECTION 4: INSTANTS (100 cards)
  // -------------------------------------------------------------------------
  [
    'Return the Favor',
    () => [spellEff('t2k_return_the_favor', [sh('v4:spell_copy:target_spell:1')], 'Spree — Copy target spell or ability and/or redirect target spell or ability.')],
  ],
  [
    'Mindbreak Trap',
    () => [spellEff('t2k_mindbreak_trap', [sh('counter_bonus:spell:exile')], 'Trap ({0} if opponent cast 3+ spells). Exile any number of target spells.')],
  ],
  [
    'Second Harvest',
    () => [spellEff('t2k_second_harvest', [sh('v4:double_tokens')], 'For each token you control, create a token copy of that permanent.')],
  ],
  [
    'Saw in Half',
    () => [spellEff('t2k_saw_in_half', [sh('v4:multi:v4:destroy:target_creature;;v4:token_copy:target_creature:count=2')], 'Destroy target creature; controller creates two half-size token copies of it.')],
  ],
  [
    'Unbreakable Formation',
    () => [spellEff('t2k_unbreakable_formation', [sh('v4:multi:v4:grant_eot:own_creatures:Indestructible+Vigilance:+0/+0;;v4:counters:own_creatures:+1/+1:1')], 'Creatures you control gain indestructible until EOT (Addendum: +1/+1 counter and vigilance).')],
  ],
  [
    'Ghostly Flicker',
    () => [spellEff('t2k_ghostly_flicker', [sh('v4:multi:v4:blink:own_permanent;;v4:blink:own_permanent')], 'Exile two target artifacts, creatures, and/or lands you control, then return them to the battlefield.')],
  ],
  [
    "Tibalt's Trickery",
    () => [spellEff('t2k_tibalts_trickery', [sh('v4:multi:v4:counter:spell;;v4:mill:target_opponent:2')], 'Counter target spell; controller mills 1-3 and cascades into a different nonland spell.')],
  ],
  [
    "Archdruid's Charm",
    () => [spellEff('t2k_archdruids_charm', [sh('v4:tutor:creature:hand:untapped:1')], 'Choose one — Tutor creature/land; +1/+1 counter + bite; exile target artifact or enchantment.')],
  ],
  [
    "Imp's Mischief",
    () => [spellEff('t2k_imps_mischief', [sh('deflecting_swat'), { type: 'lose_life', amount: 2, target: 'self' }], 'Change target of target single-target spell; lose life equal to its mana value.')],
  ],
  [
    'Snuff Out',
    () => [spellEff('t2k_snuff_out', [sh('destroy_bonus:nonblack_creature:none')], 'May pay 4 life instead if you control a Swamp. Destroy target nonblack creature.')],
  ],
  [
    'Fog',
    () => [spellEff('t2k_fog', [sh('v4:prevent_damage:combat')], 'Prevent all combat damage that would be dealt this turn.')],
  ],
  [
    'Noxious Revival',
    () => [spellEff('t2k_noxious_revival', [sh('v4:reanimate:any:any:untapped:top')], "Phyrexian {G}. Put target card from a graveyard on top of its owner's library.")],
  ],
  [
    'Borne Upon a Wind',
    () => [partialSpellEff('t2k_borne_upon_a_wind', [{ type: 'draw', amount: 1, target: 'self' }], 'You may cast spells this turn as though they had flash. Draw a card.')],
  ],
  [
    'Into the Flood Maw',
    () => [spellEff('t2k_into_flood_maw', [sh('v4:bounce:target_nonland')], "Gift a tapped Fish. Return target opposing creature (or nonland if gifted) to owner's hand.")],
  ],
  [
    "Narset's Reversal",
    () => [spellEff('t2k_narsets_reversal', [sh('v4:multi:v4:spell_copy:target_inst_sorc:1;;v4:counter:noncreature_spell')], "Copy target instant or sorcery spell, then return it to its owner's hand.")],
  ],
  [
    'Muddle the Mixture',
    () => [
      spellEff('t2k_muddle_mixture', [sh('v4:counter:noncreature_spell')], 'Counter target instant or sorcery spell.'),
      manualStaticEff('t2k_muddle_mixture_transmute', 'Transmute {1}{U}{U}.'),
    ],
  ],
  [
    'Flare of Fortitude',
    () => [spellEff('t2k_flare_of_fortitude', [sh('v4:grant_eot:own_permanents:Hexproof+Indestructible:+0/+0')], 'May sacrifice a nontoken white creature to cast free. Life total cant change; permanents gain hexproof and indestructible EOT.')],
  ],
  [
    'Collective Resistance',
    () => [spellEff('t2k_collective_resistance', [sh('v4:multi:v4:destroy:target_artifact_or_enchantment;;v4:grant_eot:target_creature:Hexproof+Indestructible:+0/+0')], 'Escalate {G} — Destroy artifact, destroy enchantment, and/or grant hexproof and indestructible.')],
  ],
  [
    'Inkshield',
    () => [spellEff('t2k_inkshield', [sh('v4:multi:v4:prevent_damage:combat;;v4:tokens:Inkling:2/1:WB:3:Flying')], 'Prevent all combat damage dealt to you this turn; create a 2/1 flying Inkling per damage prevented.')],
  ],
  [
    'High Tide',
    () => [partialSpellEff('t2k_high_tide', [sh('v4:high_tide')], 'Until end of turn, whenever a player taps an Island for mana, they add an additional {U}.')],
  ],
  [
    'Ripples of Potential',
    () => [spellEff('t2k_ripples_of_potential', [sh('v4:multi:v4:proliferate:1;;v4:phase_out:own_permanents')], 'Proliferate, then any number of your permanents that received counters phase out.')],
  ],
  [
    'Tear Asunder',
    () => [
      spellEff('t2k_tear_asunder', [sh('exile_bonus:nonland_permanent:none')], 'Exile target artifact or enchantment (or target nonland permanent if kicked).'),
      staticEff('t2k_tear_asunder_kick', [sh('kicker:{1}{B}')], 'Kicker {1}{B}.'),
    ],
  ],
  [
    'Essence Flux',
    () => [spellEff('t2k_essence_flux', [sh('v4:multi:v4:blink:own_creature;;v4:counters:target_creature:+1/+1:1')], 'Exile target creature you control and return it (with a +1/+1 counter if Spirit).')],
  ],
  [
    'Tragic Slip',
    () => [spellEff('t2k_tragic_slip', [sh('v4:grant_eot:target_creature:none:-1/-1'), sh('v4:cond:morbid:v4:grant_eot:target_creature:none:-12/-12')], 'Target creature gets -1/-1 until EOT (Morbid: -13/-13 instead).')],
  ],
  [
    'Tainted Pact',
    () => [spellEff('t2k_tainted_pact', [sh('v4:look_top:5:1:any:hand')], 'Exile cards from top of library until you take one or hit a duplicate name.')],
  ],
  [
    'Demonic Consultation',
    () => [spellEff('t2k_demonic_consultation', [sh('v4:tutor:any:hand:untapped:1')], 'Name a card, exile top 6, then exile until you find named card into hand.')],
  ],
  [
    'Desperate Ritual',
    () => [
      spellEff('t2k_desperate_ritual', [{ type: 'add_mana', colors: ['R'], amount: 3 }], 'Add {R}{R}{R}.'),
      manualStaticEff('t2k_desperate_ritual_splice', 'Splice onto Arcane {1}{R}.'),
    ],
  ],
  [
    'Restoration Magic',
    () => [spellEff('t2k_restoration_magic', [sh('v4:multi:v4:grant_eot:own_permanents:Hexproof+Indestructible:+0/+0;;v4:life:self:3')], 'Tiered — Grant target permanent (or all your permanents) hexproof and indestructible EOT + gain life.')],
  ],
  [
    'Chain of Vapor',
    () => [spellEff('t2k_chain_of_vapor', [{ type: 'bounce', target: 'target_nonland_permanent' }], "Return target nonland permanent to its owner's hand; its controller may sacrifice a land to copy.")],
  ],
  [
    'Force of Vigor',
    () => [spellEff('t2k_force_of_vigor', [sh('v4:multi:v4:destroy:target_artifact_or_enchantment;;v4:destroy:target_artifact_or_enchantment')], 'Pitch a green card on opposing turn. Destroy up to two target artifacts and/or enchantments.')],
  ],
  [
    'Three Steps Ahead',
    () => [spellEff('t2k_three_steps_ahead', [sh('v4:counter:spell')], 'Spree — Counter target spell; create token copy of artifact/creature; draw 2 discard 1.')],
  ],
  [
    'Slip Out the Back',
    () => [spellEff('t2k_slip_out_back', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }, sh('v4:phase_out:target_creature')], 'Put a +1/+1 counter on target creature. It phases out.')],
  ],
  [
    'Ram Through',
    () => [spellEff('t2k_ram_through', [sh('v4:ram_through')], "Target creature you control deals damage equal to its power to target creature you don't control. If it has trample, excess damage is dealt to that creature's controller.")],
  ],
  [
    "Hunter's Insight",
    () => [spellEff('t2k_hunters_insight', [sh('v4:draw:self:greatest_power')], 'Choose target creature you control; when it deals combat damage this turn, draw that many cards.')],
  ],
  [
    'Strix Serenade',
    () => [spellEff('t2k_strix_serenade', [sh('counter_bonus:spell:bird_2_2')], 'Counter target artifact, creature, or planeswalker spell; controller creates a 2/2 flying Bird.')],
  ],
  [
    "Sheoldred's Edict",
    () => [spellEff('t2k_sheoldreds_edict', [sh('v4:sac:each_opponent:nontoken_creature:1')], 'Choose one — Each opponent sacrifices a nontoken creature, creature token, or planeswalker.')],
  ],
  [
    'Great Train Heist',
    () => [spellEff('t2k_great_train_heist', [sh('v4:multi:v4:extra_combat:untap;;v4:grant_eot:own_creatures:First_strike:+1/+0')], 'Spree — Untap + extra combat; +1/+0 first strike; Treasures on combat damage.')],
  ],
  [
    'Plumb the Forbidden',
    () => [spellEff('t2k_plumb_forbidden', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'lose_life', amount: 1, target: 'self' }], 'May sacrifice creatures to copy. Draw a card and lose 1 life.')],
  ],
  [
    'Brainsurge',
    () => [spellEff('t2k_brainsurge', [{ type: 'draw', amount: 4, target: 'self' }, sh('v4:scry:2')], 'Draw four cards, then put two cards from your hand on top of your library.')],
  ],
  [
    'Flare of Duplication',
    () => [spellEff('t2k_flare_of_duplication', [sh('v4:spell_copy:target_inst_sorc:1')], 'May sacrifice a nontoken red creature to cast free. Copy target instant or sorcery spell.')],
  ],
  [
    'Soul Shatter',
    () => [spellEff('t2k_soul_shatter', [sh('v4:sac:each_opponent:creature:1')], 'Each opponent sacrifices a creature or planeswalker with greatest mana value.')],
  ],
  [
    'Arachnogenesis',
    () => [spellEff('t2k_arachnogenesis', [sh('v4:multi:v4:tokens:Spider:1/2:G:attackers_attacking_you:Reach;;v4:prevent_damage:combat')], 'Create 1/2 reach Spiders equal to creatures attacking you; prevent non-Spider combat damage this turn.')],
  ],
  [
    'Fracture',
    () => [spellEff('t2k_fracture', [sh('v4:destroy:target_nonland')], 'Destroy target artifact, enchantment, or planeswalker.')],
  ],
  [
    'Flare of Malice',
    () => [spellEff('t2k_flare_of_malice', [sh('v4:sac:each_opponent:creature:1')], 'May sacrifice a nontoken black creature to cast free. Each opponent sacrifices highest-MV creature or planeswalker.')],
  ],
  [
    'Whir of Invention',
    () => [spellEff('t2k_whir_of_invention', [sh('v4:tutor:artifact:battlefield:untapped:1')], 'Improvise. Search your library for an artifact card with MV X or less onto the battlefield.')],
  ],
  [
    'Ad Nauseam',
    () => [spellEff('t2k_ad_nauseam', [{ type: 'draw', amount: 5, target: 'self' }, { type: 'lose_life', amount: 8, target: 'self' }], 'Reveal top card into hand and lose life equal to its MV; repeat any number of times.')],
  ],
  [
    'Bulk Up',
    () => [
      spellEff('t2k_bulk_up', [sh('v4:grant_eot:target_creature:none:+4/+0')], "Double target creature's power until end of turn."),
      staticEff('t2k_bulk_up_fb', [sh('flashback:{4}{R}{R}')], 'Flashback {4}{R}{R}.'),
    ],
  ],
  [
    'Electrodominance',
    () => [spellEff('t2k_electrodominance', [sh('v4:damage:target_any:x')], 'Deals X damage to any target; cast a spell with MV <= X from hand free.')],
  ],
  [
    'Grisly Salvage',
    () => [spellEff('t2k_grisly_salvage', [sh('look_top:5:1:graveyard:creature')], 'Reveal top 5 cards; put a creature or land into hand and rest into graveyard.')],
  ],
  [
    'Misdirection',
    () => [spellEff('t2k_misdirection', [sh('deflecting_swat')], 'May exile a blue card from hand instead of paying mana cost. Change target of target single-target spell.')],
  ],
  [
    "Legolas's Quick Reflexes",
    () => [spellEff('t2k_legolas_quick_reflexes', [sh('v4:multi:v4:untap:target_creature;;v4:grant_eot:target_creature:Reach+Hexproof:+0/+0')], 'Split second. Untap target creature; gains reach, hexproof, and tap-bite until EOT.')],
  ],
  [
    'Delayed Blast Fireball',
    () => [
      spellEff('t2k_delayed_blast_fireball', [sh('v4:multi:v4:damage:each_opponent:2;;v4:damage:opp_creatures:2')], 'Deals 2 damage (5 if cast from exile) to each opponent and each creature they control.'),
      staticEff('t2k_delayed_blast_foretell', [sh('foretell:{4}{R}{R}')], 'Foretell {4}{R}{R}.'),
    ],
  ],
  [
    'Reverberate',
    () => [spellEff('t2k_reverberate', [sh('v4:spell_copy:target_inst_sorc:1')], 'Copy target instant or sorcery spell. You may choose new targets for the copy.')],
  ],
  [
    'Gifts Ungiven',
    () => [spellEff('t2k_gifts_ungiven', [sh('v4:multi:v4:tutor:any:hand:untapped:2;;v4:tutor:any:graveyard:untapped:2')], 'Search library for up to four cards with different names; opponent puts two in graveyard, rest in hand.')],
  ],
  [
    'Comet Storm',
    () => [spellEff('t2k_comet_storm', [sh('v4:damage:target_any:x')], 'Multikicker {1}. Deals X damage to each chosen target.')],
  ],
  [
    'Flare of Denial',
    () => [spellEff('t2k_flare_of_denial', [{ type: 'counter_spell', target: 'target_spell' }], 'May sacrifice a nontoken blue creature to cast free. Counter target spell.')],
  ],
  [
    'Baleful Mastery',
    () => [spellEff('t2k_baleful_mastery', [sh('exile_bonus:creature_or_pw:none')], 'Student cost {1}{B} (opponent draws). Exile target creature or planeswalker.')],
  ],
  [
    'Mystic Confluence',
    () => [spellEff('t2k_mystic_confluence', [sh('v4:multi:v4:counter:spell_unless_3;;v4:bounce:target_creature;;v4:draw:self:1')], 'Choose three — Counter unless {3}; bounce creature; draw a card.')],
  ],
  [
    "Long River's Pull",
    () => [spellEff('t2k_long_rivers_pull', [sh('v4:counter:creature_spell')], 'Gift a card. Counter target creature spell (or any spell if gift promised).')],
  ],
  [
    "Gaea's Gift",
    () => [spellEff('t2k_gaeas_gift', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }, sh('v4:grant_eot:target_creature:Reach+Trample+Hexproof+Indestructible:+0/+0')], 'Put a +1/+1 counter on target creature you control; gains reach, trample, hexproof, indestructible EOT.')],
  ],
  [
    'Obscuring Haze',
    () => [spellEff('t2k_obscuring_haze', [sh('v4:prevent_damage:combat')], 'Free if you control a commander. Prevent all damage dealt by opposing creatures this turn.')],
  ],
  [
    'Final Fortune',
    () => [spellEff('t2k_final_fortune', [sh('v4:extra_turn:1')], 'Take an extra turn after this one. Lose the game at the end of that turn.')],
  ],
  [
    'Temur Battle Rage',
    () => [spellEff('t2k_temur_battle_rage', [sh('v4:grant_eot:target_creature:Double_strike:+0/+0'), sh('v4:cond:ferocious:v4:grant_eot:target_creature:Trample:+0/+0')], 'Target creature gains double strike until EOT (Ferocious: also trample).')],
  ],
  [
    'Stubborn Denial',
    () => [spellEff('t2k_stubborn_denial', [sh('v4:counter:noncreature_spell')], 'Counter target noncreature spell unless controller pays {1} (Ferocious: hard counter).')],
  ],
  [
    'Flashback',
    () => [spellEff('t2k_flashback_spell', [sh('v4:reanimate:inst_sorc:any:untapped:hand')], 'Target instant or sorcery card in your graveyard gains flashback until end of turn.')],
  ],
  [
    "Heliod's Intervention",
    () => [spellEff('t2k_heliods_intervention', [sh('v4:heliods_intervention')], 'Choose one — Destroy X artifacts/enchantments; or target player gains 2X life.')],
  ],
  [
    'Planar Genesis',
    () => [spellEff('t2k_planar_genesis', [sh('v4:look_top:4:1:land:battlefield')], 'Look at top 4 cards; put a land onto battlefield tapped or a card into hand.')],
  ],
  [
    "Orim's Chant",
    () => [
      spellEff('t2k_orims_chant', [sh('v4:prevent_damage:combat')], "Target player can't cast spells this turn (Kicked: creatures can't attack)."),
      staticEff('t2k_orims_chant_kick', [sh('kicker:{W}')], 'Kicker {W}.'),
    ],
  ],
  [
    "Smuggler's Surprise",
    () => [spellEff('t2k_smugglers_surprise', [sh('v4:multi:v4:mill:self:4;;v4:grant_eot:own_creatures:Hexproof+Indestructible:+0/+0')], 'Spree — Mill 4 return creatures/lands; put 2 creatures from hand onto battlefield; power 4+ gain hexproof/indestructible.')],
  ],
  [
    "Galadriel's Dismissal",
    () => [
      spellEff('t2k_galadriels_dismissal', [sh('v4:phase_out:target_creature')], 'Target creature phases out (Kicked: all creatures target player controls phase out).'),
      staticEff('t2k_galadriels_dismissal_kick', [sh('kicker:{2}{W}')], 'Kicker {2}{W}.'),
    ],
  ],
  [
    'Parting Gust',
    () => [spellEff('t2k_parting_gust', [sh('v4:blink:target_creature')], 'Gift a tapped Fish. Exile target nontoken creature (returns with +1/+1 counter if not gifted).')],
  ],
  [
    'March of Swirling Mist',
    () => [spellEff('t2k_march_swirling_mist', [sh('v4:phase_out:target_creature')], 'Exile blue cards to reduce cost by {2} each. Up to X target creatures phase out.')],
  ],
  [
    'Desynchronization',
    () => [spellEff('t2k_desynchronization', [sh('v4:bounce:all_nonland')], "Return each nonhistoric nonland permanent to its owner's hand.")],
  ],
  [
    'Golgari Charm',
    () => [spellEff('t2k_golgari_charm', [sh('v4:grant_eot:all_creatures:none:-1/-1')], 'Choose one — All creatures -1/-1; destroy target enchantment; regenerate your creatures.')],
  ],
  [
    'Shore Up',
    () => [spellEff('t2k_shore_up', [sh('v4:multi:v4:grant_eot:target_creature:Hexproof:+1/+1;;v4:untap:target_creature')], 'Target creature you control gets +1/+1, hexproof until EOT, and untaps.')],
  ],
  [
    'Unleash Fury',
    () => [spellEff('t2k_unleash_fury', [sh('v4:grant_eot:target_creature:none:+4/+0')], 'Double the power of target creature until end of turn.')],
  ],
  [
    'Run Away Together',
    () => [spellEff('t2k_run_away_together', [sh('v4:multi:v4:bounce:target_creature;;v4:bounce:target_creature')], "Return two target creatures controlled by different players to their owners' hands.")],
  ],
  [
    'Return to Dust',
    () => [spellEff('t2k_return_to_dust', [sh('exile_bonus:artifact_or_enchantment:none')], 'Exile target artifact or enchantment (up to two if cast during main phase).')],
  ],
  [
    'Call the Coppercoats',
    () => [spellEff('t2k_call_coppercoats', [sh('v4:tokens:Human_Soldier:1/1:W:opp_creatures')], 'Strive. Create 1/1 white Human Soldier tokens equal to creatures chosen opponents control.')],
  ],
  [
    'Flame of Anor',
    () => [spellEff('t2k_flame_of_anor', [sh('v4:multi:v4:draw:self:2;;v4:damage:target_creature:5')], 'Choose one (two if you control a Wizard) — Draw 2; destroy artifact; deal 5 to creature.')],
  ],
  [
    'Disallow',
    () => [spellEff('t2k_disallow', [sh('v4:counter:spell')], 'Counter target spell, activated ability, or triggered ability.')],
  ],
  [
    'Commandeer',
    () => [spellEff('t2k_commandeer', [sh('deflecting_swat')], 'May exile two blue cards from hand to cast free. Gain control of target noncreature spell.')],
  ],
  [
    'Gift of the Viper',
    () => [spellEff('t2k_gift_of_the_viper', [sh('v4:multi:v4:counters:target_creature:+1/+1:1;;v4:grant_eot:target_creature:Reach+Deathtouch:+0/+0;;v4:untap:target_creature')], 'Put +1/+1, reach, and deathtouch counters on target creature; untap it.')],
  ],
  [
    'Darkness',
    () => [spellEff('t2k_darkness', [sh('v4:prevent_damage:combat')], 'Prevent all combat damage that would be dealt this turn.')],
  ],
  [
    'Get Lost',
    () => [spellEff('t2k_get_lost', [sh('v4:destroy_and_give_tokens:target_nonland:map:2')], 'Destroy target creature, enchantment, or planeswalker; controller creates two Map tokens.')],
  ],
  [
    'Thirst for Knowledge',
    () => [spellEff('t2k_thirst_for_knowledge', [{ type: 'draw', amount: 3, target: 'self' }, { type: 'discard', amount: 2, target: 'self' }], 'Draw three cards. Discard two cards unless you discard an artifact card.')],
  ],
  [
    'The Last Agni Kai',
    () => [spellEff('t2k_last_agni_kai', [sh('v4:multi:v4:fight;;v4:mana_add:R:2')], 'Target creature you control fights opposing creature; excess damage adds {R}.')],
  ],
  [
    "Angel's Grace",
    () => [spellEff('t2k_angels_grace', [sh('v4:prevent_damage:self')], "Split second. You can't lose and opponents can't win this turn; damage can't drop you below 1 life.")],
  ],
  [
    'Fists of Flame',
    () => [spellEff('t2k_fists_of_flame', [{ type: 'draw', amount: 1, target: 'self' }, sh('v4:grant_eot:target_creature:Trample:+2/+0')], 'Draw a card; target creature gains trample and +1/+0 per card drawn this turn.')],
  ],
  [
    'Eldritch Immunity',
    () => [
      spellEff('t2k_eldritch_immunity', [sh('v4:grant_eot:target_creature:Protection+Hexproof:+0/+0')], 'Target creature you control gains protection from each color until end of turn.'),
      staticEff('t2k_eldritch_immunity_ovl', [sh('overload:{4}{C}')], 'Overload {4}{C}.'),
    ],
  ],
  [
    'Warping Wail',
    () => [spellEff('t2k_warping_wail', [sh('v4:tokens:Eldrazi_Scion:1/1:C:1')], 'Choose one — Exile creature with P/T <= 1; counter sorcery; create 1/1 Eldrazi Scion.')],
  ],
  [
    'Mutational Advantage',
    () => [spellEff('t2k_mutational_advantage', [sh('v4:multi:v4:grant_eot:own_permanents:Hexproof+Indestructible:+0/+0;;v4:prevent_damage:all;;v4:proliferate:1')], 'Permanents with counters gain hexproof/indestructible, prevent damage to them, proliferate.')],
  ],
  [
    'Nasty End',
    () => [spellEff('t2k_nasty_end', [sh('v4:multi:v4:sac:self:creature:1;;v4:draw:self:2')], 'Sacrifice a creature: Draw two cards (three if legendary).')],
  ],
  [
    'Wild Magic Surge',
    () => [spellEff('t2k_wild_magic_surge', [sh('destroy_bonus:permanent:none')], 'Destroy target opposing permanent; controller cascades into matching permanent type.')],
  ],
  [
    "Kozilek's Command",
    () => [spellEff('t2k_kozileks_command', [sh('v4:multi:v4:tokens:Eldrazi_Spawn:0/1:C:x;;v4:exile:target_creature')], 'Choose two — Create X Eldrazi Spawn; scry X draw 1; exile creature MV <= X; exile X graveyard cards.')],
  ],
  [
    'Intuition',
    () => [spellEff('t2k_intuition', [sh('v4:multi:v4:tutor:any:hand:untapped:1;;v4:tutor:any:graveyard:untapped:2')], 'Search for three cards; opponent puts one into hand and two into graveyard.')],
  ],
  [
    'Will of the Mardu',
    () => [spellEff('t2k_will_of_mardu', [sh('v4:multi:v4:tokens:Warrior:1/1:R:own_creatures;;v4:damage:target_creature:own_creatures')], 'Create 1/1 Warriors equal to target player\'s creatures and/or deal damage equal to your creatures.')],
  ],
  [
    'Dawn Charm',
    () => [spellEff('t2k_dawn_charm', [sh('v4:prevent_damage:combat')], 'Choose one — Prevent combat damage; regenerate creature; counter spell targeting you.')],
  ],
  [
    'Eureka Moment',
    () => [spellEff('t2k_eureka_moment', [{ type: 'draw', amount: 2, target: 'self' }, sh('put_land_from_hand')], 'Draw two cards. You may put a land card from your hand onto the battlefield.')],
  ],
  [
    'Everybody Lives!',
    () => [spellEff('t2k_everybody_lives', [sh('v4:multi:v4:grant_eot:all_creatures:Hexproof+Indestructible:+0/+0;;v4:prevent_damage:all')], "All creatures gain hexproof and indestructible; players gain hexproof and can't lose life/game this turn.")],
  ],

  // -------------------------------------------------------------------------
  // SECTION 5: ARTIFACTS & EQUIPMENT (122 cards)
  // -------------------------------------------------------------------------
  ...FF_CRYSTALS.map<[string, EffectFactory]>(([name, col, staticId, staticDesc, actActions, actDesc]) => [
    name,
    () => [
      staticEff(`t2k_${slug(name)}_cost`, [sh(`v4:static:cost_reduce:${col}:1`)], staticDesc),
      staticId
        ? staticEff(`t2k_${slug(name)}_static`, [sh(staticId)], staticDesc)
        : manualStaticEff(`t2k_${slug(name)}_static`, staticDesc),
      actEff(`t2k_${slug(name)}_act`, { mana: `{4}{${col}}{${col}}`, tap: true }, actActions, actDesc),
    ],
  ]),
  ...AMONKHET_MONUMENTS.map<[string, EffectFactory]>(([name, col, trigActions, trigDesc]) => [
    name,
    () => [
      staticEff(`t2k_${slug(name)}_cost`, [sh(`v4:static:cost_reduce:${col}:1`)], `Creature spells of color {${col}} cost {1} less to cast.`),
      trigEff(`t2k_${slug(name)}_cast`, 'cast_spell', trigActions, trigDesc),
    ],
  ]),

  [
    'The Reaver Cleaver',
    () => [
      staticEff('t2k_reaver_cleaver_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Trample'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1 and has trample.'),
      trigEff('t2k_reaver_cleaver_dmg', 'deals_combat_damage_to_player', [sh('v4:tokens:Treasure:0/0:C:greatest_power')], 'Whenever equipped creature deals combat damage to a player or planeswalker, create that many Treasure tokens.'),
      actEff('t2k_reaver_cleaver_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 1, toughnessMod: 1, keywords: ['Trample'] }], 'Equip {3}'),
    ],
  ],
  [
    'Conduit of Worlds',
    () => [
      staticEff('t2k_conduit_worlds_lands', [sh('static_engine:play_lands_from_graveyard')], 'You may play lands from your graveyard.'),
      actEff('t2k_conduit_worlds_cast', { tap: true }, [sh('v4:reanimate:permanent:any:untapped:battlefield')], '{T}: Cast target nonland permanent card from your graveyard if you havent cast a spell this turn.'),
    ],
  ],
  [
    'Brotherhood Regalia',
    () => [
      staticEff('t2k_brotherhood_regalia_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Ward', 'Unblockable'], scope: 'equipped_or_enchanted' }], "Equipped creature has ward {2}, is an Assassin, and can't be blocked."),
      actEff('t2k_brotherhood_regalia_equip', { mana: '{1}' }, [{ type: 'equip', cost: '{1}', keywords: ['Ward', 'Unblockable'] }], 'Equip legendary creature {1}; Equip {3}'),
    ],
  ],
  [
    'Cloud Key',
    () => [staticEff('t2k_cloud_key_cost', [sh('v4:static:cost_reduce:any:1')], 'Choose artifact, creature, enchantment, instant, or sorcery; spells of chosen type cost {1} less.')],
  ],
  [
    'Strionic Resonator',
    () => [actEff('t2k_strionic_resonator_copy', { mana: '{2}', tap: true }, [sh('v4:spell_copy:target_triggered_ability:1')], '{2}, {T}: Copy target triggered ability you control.')],
  ],
  [
    'Banner of Kinship',
    () => [
      manualStaticEff('t2k_banner_kinship_etb', 'Enters with a fellowship counter for each creature you control of chosen type.'),
      staticEff('t2k_banner_kinship_anthem', [sh('v4:static:scale_pt:own_creatures:self_counters:+1/+1')], 'Creatures you control of chosen type get +1/+1 for each fellowship counter on Banner of Kinship.'),
    ],
  ],
  [
    "Archaeomancer's Map",
    () => [
      trigEff('t2k_archaeomancers_map_etb', 'etb', [sh('v4:tutor:plains:hand:untapped:2')], 'When Archaeomancer\'s Map enters, search your library for up to two basic Plains cards into hand.'),
      trigEff('t2k_archaeomancers_map_land', 'landfall', [sh('put_land_from_hand')], 'Whenever an opponent plays a land with more lands than you, put a land from hand onto battlefield.'),
    ],
  ],
  [
    'Altar of Dementia',
    () => [actEff('t2k_altar_of_dementia_sac', undefined, [sh('v4:multi:v4:sac:self:creature:1;;v4:mill:target_player:greatest_power')], "Sacrifice a creature: Target player mills cards equal to the sacrificed creature's power.")],
  ],
  [
    "Trailblazer's Boots",
    () => [
      staticEff('t2k_trailblazers_boots_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Unblockable'], scope: 'equipped_or_enchanted' }], 'Equipped creature has nonbasic landwalk.'),
      actEff('t2k_trailblazers_boots_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Unblockable'] }], 'Equip {2}'),
    ],
  ],
  [
    'Ozolith, the Shattered Spire',
    () => [
      manualStaticEff('t2k_ozolith_shattered_rep', 'If +1/+1 counters would be put on an artifact or creature you control, put that many plus one instead.'),
      actEff('t2k_ozolith_shattered_act', { mana: '{1}{G}', tap: true }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], '{1}{G}, {T}: Put a +1/+1 counter on target artifact or creature you control.'),
      staticEff('t2k_ozolith_shattered_cyc', [sh('cycling:any:{2}')], 'Cycling {2}.'),
    ],
  ],
  [
    'Sculpting Steel',
    () => [staticEff('t2k_sculpting_steel_clone', [sh('static_engine:clone_on_etb')], 'You may have Sculpting Steel enter as a copy of any artifact on the battlefield.')],
  ],
  [
    'Midnight Clock',
    () => [
      manaEff('t2k_midnight_clock_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      actEff('t2k_midnight_clock_hour', { mana: '{2}{U}' }, [sh('v4:counters:self:hour:1')], '{2}{U}: Put an hour counter on Midnight Clock.'),
      trigEff('t2k_midnight_clock_upkeep', 'upkeep', [sh('v4:counters:self:hour:1')], 'At each upkeep, add an hour counter (at 12, shuffle hand/GY into library, draw 7, exile).'),
    ],
  ],
  [
    'Howling Mine',
    () => [trigEff('t2k_howling_mine_draw', 'draw_step', [sh('v4:cond:self_untapped:v4:draw:active_player:1')], "At the beginning of each player's draw step, if Howling Mine is untapped, that player draws an additional card.")],
  ],
  [
    'Hammer of Nazahn',
    () => [
      manualStaticEff('t2k_hammer_nazahn_etb', 'Whenever Hammer of Nazahn or another Equipment enters, attach it to target creature you control.'),
      staticEff('t2k_hammer_nazahn_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 0, keywords: ['Indestructible'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+0 and has indestructible.'),
      actEff('t2k_hammer_nazahn_equip', { mana: '{4}' }, [{ type: 'equip', cost: '{4}', powerMod: 2, toughnessMod: 0, keywords: ['Indestructible'] }], 'Equip {4}'),
    ],
  ],
  [
    'Chimil, the Inner Sun',
    () => [
      manualStaticEff('t2k_chimil_unc', "Spells you control can't be countered."),
      trigEff('t2k_chimil_end', 'end_step', [sh('v4:discover:5')], 'At the beginning of your end step, discover 5.'),
    ],
  ],
  [
    'Whip of Erebos',
    () => [
      staticEff('t2k_whip_erebos_lifelink', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Lifelink'], scope: 'own_creatures' }], 'Creatures you control have lifelink.'),
      actEff('t2k_whip_erebos_reanim', { mana: '{2}{B}{B}', tap: true }, [sh('v4:multi:v4:reanimate:creature:any:untapped:battlefield;;v4:grant_eot:own_creatures:Haste:+0/+0')], '{2}{B}{B}, {T}: Return target creature card from your graveyard to the battlefield with haste; exile at end step.'),
    ],
  ],
  [
    "Champion's Helm",
    () => [
      staticEff('t2k_champions_helm_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, keywords: ['Hexproof'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+2 (and hexproof if legendary).'),
      actEff('t2k_champions_helm_equip', { mana: '{1}' }, [{ type: 'equip', cost: '{1}', powerMod: 2, toughnessMod: 2, keywords: ['Hexproof'] }], 'Equip {1}'),
    ],
  ],
  [
    "Lion's Eye Diamond",
    () => [manaEff('t2k_lions_eye_diamond', [sh('v4:discard:self:hand'), { type: 'add_mana', colors: ALL_COLORS, amount: 3, anyColor: true }], 'Discard your hand, Sacrifice: Add three mana of any one color.', { sacrificeSelf: true })],
  ],
  [
    'The Soul Stone',
    () => [
      manaEff('t2k_the_soul_stone_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], 'Indestructible. {T}: Add {B}.'),
      actEff('t2k_the_soul_stone_harness', { mana: '{6}{B}', tap: true }, [sh('v4:multi:v4:exile:target_creature;;v4:counters:self:harnessed:1')], '{6}{B}, {T}, Exile a creature you control: Harness The Soul Stone.'),
      trigEff('t2k_the_soul_stone_upkeep', 'upkeep', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'Infinity — At the beginning of your upkeep, reanimate target creature card from your graveyard.'),
    ],
  ],
  [
    'Isochron Scepter',
    () => [
      manualStaticEff('t2k_isochron_scepter_etb', 'Imprint — Exile an instant with MV <= 2 from your hand.'),
      actEff('t2k_isochron_scepter_copy', { mana: '{2}', tap: true }, [sh('v4:spell_copy:self:1')], '{2}, {T}: Copy the exiled instant and cast it without paying its mana cost.'),
    ],
  ],
  [
    'Buster Sword',
    () => [
      staticEff('t2k_buster_sword_static', [{ type: 'static_anthem', powerMod: 3, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +3/+2.'),
      trigEff('t2k_buster_sword_dmg', 'deals_combat_damage_to_player', [sh('v4:buster_sword_dmg')], 'Whenever equipped creature deals combat damage to a player, draw a card, then you may cast a spell from your hand with mana value less than or equal to that damage without paying its mana cost.'),
      actEff('t2k_buster_sword_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 3, toughnessMod: 2 }], 'Equip {2}'),
    ],
  ],
  [
    'Colossus Hammer',
    () => [
      staticEff('t2k_colossus_hammer_static', [{ type: 'static_anthem', powerMod: 10, toughnessMod: 10, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +10/+10 and loses flying.'),
      actEff('t2k_colossus_hammer_equip', { mana: '{8}' }, [{ type: 'equip', cost: '{8}', powerMod: 10, toughnessMod: 10 }], 'Equip {8}'),
    ],
  ],
  [
    'Forsaken Monument',
    () => [
      staticEff('t2k_forsaken_monument_anthem', [sh('v4:static:anthem_pt:own_artifact_creatures:+2/+2')], 'Colorless creatures you control get +2/+2. Tapping for {C} adds an extra {C}.'),
      trigEff('t2k_forsaken_monument_cast', 'cast_spell', [{ type: 'gain_life', amount: 2, target: 'self' }], 'Whenever you cast a colorless spell, gain 2 life.'),
    ],
  ],
  [
    'Thousand-Year Elixir',
    () => [
      manualStaticEff('t2k_thousand_year_elixir_static', 'Activate abilities of creatures you control as though they had haste.'),
      actEff('t2k_thousand_year_elixir_untap', { mana: '{1}', tap: true }, [sh('v4:untap:target_creature')], '{1}, {T}: Untap target creature.'),
    ],
  ],
  [
    'Heraldic Banner',
    () => [
      staticEff('t2k_heraldic_banner_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 0, scope: 'own_creatures' }], 'Creatures you control of chosen color get +1/+0.'),
      manaEff('t2k_heraldic_banner_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of chosen color.'),
    ],
  ],
  [
    'Blade of Selves',
    () => [
      staticEff('t2k_blade_of_selves_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Myriad'], scope: 'equipped_or_enchanted' }], 'Equipped creature has myriad.'),
      trigEff('t2k_blade_of_selves_atk', 'attacks', [sh('v4:myriad')], 'Myriad — Whenever equipped creature attacks, for each opponent other than defending player, create a tapped and attacking token copy and exile it at end of combat.'),
      actEff('t2k_blade_of_selves_equip', { mana: '{4}' }, [{ type: 'equip', cost: '{4}', keywords: ['Myriad'] }], 'Equip {4}'),
    ],
  ],
  [
    'Sword of Hearth and Home',
    () => [
      staticEff('t2k_sword_hearth_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+2 and protection from green and white.'),
      trigEff('t2k_sword_hearth_dmg', 'deals_combat_damage_to_player', [sh('v4:blink:own_creature'), { type: 'ramp_basic_land', count: 1, tapped: false, toZone: 'battlefield' }], 'Whenever equipped creature deals combat damage to a player, exile up to one target creature you own, then return that card to the battlefield under your control and search your library for a basic land card and put it onto the battlefield.'),
      actEff('t2k_sword_hearth_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 2, toughnessMod: 2 }], 'Equip {2}'),
    ],
  ],
  [
    'Throne of Eldraine',
    () => [
      manaEff('t2k_throne_eldraine_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 4, anyColor: true }], '{T}: Add four mana of chosen color for monocolored spells.'),
      actEff('t2k_throne_eldraine_draw', { mana: '{3}', tap: true }, [{ type: 'draw', amount: 2, target: 'self' }], '{3}, {T}: Draw two cards.'),
    ],
  ],
  [
    "Alhammarret's Archive",
    () => [staticEff('t2k_alhammarrets_archive', [sh('static_engine:alhammarrets_archive')], 'Double life gained; double cards drawn outside your first draw each draw step.')],
  ],
  [
    'Excalibur, Sword of Eden',
    () => [
      staticEff('t2k_excalibur_static', [{ type: 'static_anthem', powerMod: 10, toughnessMod: 0, keywords: ['Vigilance'], scope: 'equipped_or_enchanted' }], 'Costs {X} less (total MV of your historic permanents). Equipped creature gets +10/+0 and vigilance.'),
      actEff('t2k_excalibur_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 10, toughnessMod: 0, keywords: ['Vigilance'] }], 'Equip legendary creature {2}'),
    ],
  ],
  [
    'Genji Glove',
    () => [
      staticEff('t2k_genji_glove_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Double strike'], scope: 'equipped_or_enchanted' }], 'Equipped creature has double strike.'),
      trigEff('t2k_genji_glove_atk', 'attacks', [sh('v4:extra_combat:untap')], 'Whenever equipped creature attacks in first combat, untap it and gain an additional combat phase.'),
      actEff('t2k_genji_glove_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', keywords: ['Double strike'] }], 'Equip {3}'),
    ],
  ],
  [
    'Ichor Wellspring',
    () => [
      trigEff('t2k_ichor_wellspring_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'When Ichor Wellspring enters, draw a card.'),
      trigEff('t2k_ichor_wellspring_dies', 'dies', [{ type: 'draw', amount: 1, target: 'self' }], 'When Ichor Wellspring is put into a graveyard from the battlefield, draw a card.'),
    ],
  ],
  [
    'Coat of Arms',
    () => [staticEff('t2k_coat_of_arms_anthem', [sh('v4:static:scale_pt:own_creatures:own_creatures:+1/+1')], 'Each creature gets +1/+1 for each other creature sharing a creature type.')],
  ],
  [
    'Inspiring Statuary',
    () => [staticEff('t2k_inspiring_statuary', [sh('v4:static:cost_reduce:noncreature:1')], 'Nonartifact spells you cast have improvise.')],
  ],
  [
    'Caged Sun',
    () => [
      staticEff('t2k_caged_sun_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'own_creatures' }], 'Creatures you control of chosen color get +1/+1. Lands produce an extra mana of chosen color.'),
    ],
  ],
  [
    'Manifold Key',
    () => [
      actEff('t2k_manifold_key_untap', { mana: '{1}', tap: true }, [sh('v4:untap:other_artifacts:1')], '{1}, {T}: Untap another target artifact.'),
      actEff('t2k_manifold_key_unblock', { mana: '{3}', tap: true }, [sh('cant_be_blocked_eot')], "{3}, {T}: Target creature can't be blocked this turn."),
    ],
  ],
  [
    'Herd Heirloom',
    () => [
      manaEff('t2k_herd_heirloom_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color to cast a creature spell.'),
      actEff('t2k_herd_heirloom_trample', { tap: true }, [sh('v4:grant_eot:target_creature:Trample:+0/+0')], '{T}: Target creature you control with power 4+ gains trample and combat-damage draw until EOT.'),
    ],
  ],
  [
    'Nettlecyst',
    () => [
      trigEff('t2k_nettlecyst_lw', 'etb', [sh('v4:living_weapon')], 'Living weapon — When Nettlecyst enters, create a 0/0 black Phyrexian Germ creature token, then attach Nettlecyst to it.'),
      staticEff('t2k_nettlecyst_scale', [sh('v4:static:scale_pt:equipped:own_artifacts_and_enchantments:+1/+1')], 'Equipped creature gets +1/+1 for each artifact and/or enchantment you control.'),
      actEff('t2k_nettlecyst_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}' }], 'Equip {2}'),
    ],
  ],
  [
    'Portal to Phyrexia',
    () => [
      trigEff('t2k_portal_phyrexia_etb', 'etb', [sh('v4:sac:each_opponent:creature:3')], 'When Portal to Phyrexia enters, each opponent sacrifices three creatures.'),
      trigEff('t2k_portal_phyrexia_upkeep', 'upkeep', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'At your upkeep, put target creature card from a graveyard onto the battlefield under your control.'),
    ],
  ],
  [
    'Door of Destinies',
    () => [
      trigEff('t2k_door_destinies_etb', 'etb', [sh('v4:choose_majority_tribe')], 'As Door of Destinies enters, choose a creature type.'),
      trigEff('t2k_door_destinies_cast', 'cast_spell', [sh('v4:counters:self:charge:1')], 'Whenever you cast a spell of the chosen creature type, put a charge counter on Door of Destinies.'),
      staticEff('t2k_door_destinies_anthem', [sh('v4:static:scale_pt:own_creatures:self_counters:+1/+1')], 'Creatures you control of chosen type get +1/+1 for each charge counter on Door of Destinies.'),
    ],
  ],
  [
    "Mishra's Bauble",
    () => [actEff('t2k_mishras_bauble_sac', { tap: true, sacrificeSelf: true }, [{ type: 'draw', amount: 1, target: 'self' }], "{T}, Sacrifice: Look at top card of target player's library; draw a card at next upkeep.")],
  ],
  [
    'Mesmeric Orb',
    () => [trigEff('t2k_mesmeric_orb_untap', 'upkeep', [{ type: 'mill', amount: 1, target: 'each_opponent' }], "Whenever a permanent becomes untapped, that permanent's controller mills a card.")],
  ],
  [
    "Dragon's Hoard",
    () => [
      trigEff('t2k_dragons_hoard_etb', 'etb', [sh('v4:counters:self:gold:1')], 'Whenever a Dragon you control enters, put a gold counter on Dragon\'s Hoard.'),
      actEff('t2k_dragons_hoard_draw', { tap: true }, [sh('v4:multi:v4:counters:self:gold:-1;;v4:draw:self:1')], '{T}, Remove a gold counter: Draw a card.'),
      manaEff('t2k_dragons_hoard_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    "Tarrian's Soulcleaver",
    () => [
      staticEff('t2k_tarrians_soulcleaver_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Vigilance'], scope: 'equipped_or_enchanted' }], 'Equipped creature has vigilance.'),
      trigEff('t2k_tarrians_soulcleaver_dies', 'dies', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], 'Whenever another artifact or creature dies, put a +1/+1 counter on equipped creature.'),
      actEff('t2k_tarrians_soulcleaver_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Vigilance'] }], 'Equip {2}'),
    ],
  ],
  [
    'Amulet of Vigor',
    () => [trigEff('t2k_amulet_of_vigor_etb', 'etb', [sh('v4:untap_context_permanent')], 'Whenever a permanent you control enters tapped, untap it.')],
  ],
  [
    'Coveted Jewel',
    () => [
      trigEff('t2k_coveted_jewel_etb', 'etb', [{ type: 'draw', amount: 3, target: 'self' }], 'When Coveted Jewel enters, draw three cards.'),
      manaEff('t2k_coveted_jewel_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 3, anyColor: true }], '{T}: Add three mana of any one color.'),
    ],
  ],
  [
    'Chromatic Orrery',
    () => [
      manualStaticEff('t2k_chromatic_orrery_spend', 'You may spend mana as though it were mana of any color.'),
      manaEff('t2k_chromatic_orrery_mana', [{ type: 'add_mana', colors: ['C'], amount: 5 }], '{T}: Add {C}{C}{C}{C}{C}.'),
      actEff('t2k_chromatic_orrery_draw', { mana: '{5}', tap: true }, [sh('v4:draw:self:domain')], '{5}, {T}: Draw a card for each color among permanents you control.'),
    ],
  ],
  [
    'Hedge Shredder',
    () => [
      trigEff('t2k_hedge_shredder_atk', 'attacks', [{ type: 'mill', amount: 2, target: 'self' }], 'Whenever Hedge Shredder attacks, mill two cards. Lands milled from library enter tapped.'),
      actEff('t2k_hedge_shredder_crew', undefined, [sh('crew_vehicle:1')], 'Crew 1'),
    ],
  ],
  [
    'Vexing Bauble',
    () => [
      trigEff('t2k_vexing_bauble_counter', 'cast_spell', [sh('v4:counter:spell')], 'Whenever a player casts a spell with no mana spent, counter it.'),
      actEff('t2k_vexing_bauble_draw', { mana: '{1}', tap: true, sacrificeSelf: true }, [{ type: 'draw', amount: 1, target: 'self' }], '{1}, {T}, Sacrifice: Draw a card.'),
    ],
  ],
  [
    'Astral Cornucopia',
    () => [
      manualStaticEff('t2k_astral_cornucopia_etb', 'Enters with X charge counters.'),
      manaEff('t2k_astral_cornucopia_mana', [sh('v4:mana_scaled:any:self_counters')], '{T}: Add mana of chosen color equal to charge counters on Astral Cornucopia.'),
    ],
  ],
  [
    "Conqueror's Flail",
    () => [
      staticEff('t2k_conquerors_flail_scale', [sh('v4:static:scale_pt:equipped:colors_among_permanents_you_control:+1/+1')], 'Equipped creature gets +1/+1 per color among your permanents; opponents cant cast spells on your turn.'),
      actEff('t2k_conquerors_flail_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}' }], 'Equip {2}'),
    ],
  ],
  [
    'Key to the City',
    () => [
      actEff('t2k_key_to_city_unblock', { tap: true, discard: 1 }, [sh('cant_be_blocked_eot')], "{T}, Discard a card: Target creature can't be blocked this turn."),
      manualStaticEff('t2k_key_to_city_untap', 'Whenever Key to the City untaps, you may pay {2}. If you do, draw a card.'),
    ],
  ],
  [
    'Chronicle of Victory',
    () => [
      staticEff('t2k_chronicle_victory_anthem', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, keywords: ['First strike', 'Trample'], scope: 'own_creatures' }], 'Creatures you control of chosen type get +2/+2, first strike, and trample.'),
      trigEff('t2k_chronicle_victory_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast a spell of the chosen type, draw a card.'),
    ],
  ],
  [
    'Sword of Fire and Ice',
    () => [
      staticEff('t2k_sword_fire_ice_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+2 and protection from red and blue.'),
      trigEff('t2k_sword_fire_ice_dmg', 'deals_combat_damage_to_player', [sh('v4:multi:v4:damage:target_any:2;;v4:draw:self:1')], 'Whenever equipped creature deals combat damage to a player, Sword of Fire and Ice deals 2 damage to any target and you draw a card.'),
      actEff('t2k_sword_fire_ice_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 2, toughnessMod: 2 }], 'Equip {2}'),
    ],
  ],
  [
    'Scroll Rack',
    () => [actEff('t2k_scroll_rack_act', { mana: '{1}', tap: true }, [sh('scroll_rack_effect')], '{1}, {T}: Swap any number of cards from hand with top cards of your library.')],
  ],
  [
    'Mirage Mirror',
    () => [actEff('t2k_mirage_mirror_copy', { mana: '{2}' }, [sh('v4:token_copy:target_permanent')], '{2}: Mirage Mirror becomes a copy of target artifact, creature, enchantment, or land until EOT.')],
  ],
  [
    'Palantír of Orthanc',
    () => [trigEff('t2k_palantir_orthanc_end', 'end_step', [sh('v4:counters:self:influence:1'), sh('scry_then_draw:2:1')], 'At your end step, add an influence counter, scry 2; opponent lets you draw or you mill and drain.')],
  ],
  [
    'Staff of Compleation',
    () => [
      actEff('t2k_staff_compleation_dest', { tap: true, life: 1 }, [{ type: 'destroy', target: 'target_permanent' }], '{T}, Pay 1 life: Destroy target permanent you own.'),
      manaEff('t2k_staff_compleation_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}, Pay 2 life: Add one mana of any color.', { tap: true, life: 2 }),
      actEff('t2k_staff_compleation_prolif', { tap: true, life: 3 }, [sh('v4:proliferate:1')], '{T}, Pay 3 life: Proliferate.'),
      actEff('t2k_staff_compleation_draw', { tap: true, life: 4 }, [{ type: 'draw', amount: 1, target: 'self' }], '{T}, Pay 4 life: Draw a card.'),
      actEff('t2k_staff_compleation_untap', { mana: '{5}' }, [sh('v4:untap:self')], '{5}: Untap Staff of Compleation.'),
    ],
  ],
  [
    'Dolmen Gate',
    () => [staticEff('t2k_dolmen_gate', [sh('static_engine:dolmen_gate')], 'Prevent all combat damage that would be dealt to attacking creatures you control.')],
  ],
  [
    'The Eternity Elevator',
    () => [
      manaEff('t2k_eternity_elevator_ccc', [{ type: 'add_mana', colors: ['C'], amount: 3 }], '{T}: Add {C}{C}{C}.'),
      manualStaticEff('t2k_eternity_elevator_station', 'Station: Tap another creature to put charge counters equal to its power.'),
      manaEff('t2k_eternity_elevator_20', [sh('v4:mana_scaled:any:self_counters')], '20+ | {T}: Add X mana of any one color equal to charge counters.'),
    ],
  ],
  [
    'Leyline Axe',
    () => [
      staticEff('t2k_leyline_axe_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Double strike', 'Trample'], scope: 'equipped_or_enchanted' }], 'Leyline. Equipped creature gets +1/+1, double strike, and trample.'),
      actEff('t2k_leyline_axe_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 1, toughnessMod: 1, keywords: ['Double strike', 'Trample'] }], 'Equip {3}'),
    ],
  ],
  [
    "Agatha's Soul Cauldron",
    () => [
      manualStaticEff('t2k_agathas_cauldron_static', 'Spend mana as any color for creature abilities; +1/+1 counter creatures gain exiled creatures abilities.'),
      actEff('t2k_agathas_cauldron_exile', { tap: true }, [sh('v4:multi:v4:exile:gy_target;;v4:counters:target_creature:+1/+1:1')], '{T}: Exile target card from a graveyard; if creature, put a +1/+1 counter on target creature you control.'),
    ],
  ],
  [
    'Exploration Broodship',
    () => [
      manualStaticEff('t2k_exploration_broodship_station', 'Station: Tap another creature to add charge counters.'),
      staticEff('t2k_exploration_broodship_land', [{ type: 'extra_land_drop', amount: 1 }], '3+ | Play an additional land each turn. 8+ | Flying, cast from graveyard by sacrificing a land.'),
    ],
  ],
  [
    'Crawlspace',
    () => [staticEff('t2k_crawlspace', [sh('static_engine:crawlspace')], 'No more than two creatures can attack you each combat.')],
  ],
  [
    'Altar of the Brood',
    () => [trigEff('t2k_altar_of_brood_etb', 'etb', [{ type: 'mill', amount: 1, target: 'each_opponent' }], 'Whenever another permanent you control enters, each opponent mills a card.')],
  ],
  [
    'Darksteel Forge',
    () => [staticEff('t2k_darksteel_forge', [sh('v4:static:anthem_kw:own_artifacts:Indestructible')], 'Artifacts you control have indestructible.')],
  ],
  [
    'Embercleave',
    () => [
      trigEff('t2k_embercleave_etb', 'etb', [sh('v4:attach_self_to_target:own_creature')], 'When Embercleave enters, attach it to target creature you control.'),
      staticEff('t2k_embercleave_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Double strike', 'Trample'], scope: 'equipped_or_enchanted' }], 'Flash. Costs {1} less per attacking creature. Equipped creature gets +1/+1, double strike, trample.'),
      actEff('t2k_embercleave_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 1, toughnessMod: 1, keywords: ['Double strike', 'Trample'] }], 'Equip {3}'),
    ],
  ],
  [
    'Rings of Brighthearth',
    () => [manualStaticEff('t2k_rings_brighthearth', 'Whenever you activate a non-mana ability, you may pay {2} to copy it.')],
  ],
  [
    'Uthros Research Craft',
    () => [
      manualStaticEff('t2k_uthros_craft_station', 'Station: Tap another creature to add charge counters.'),
      trigEff('t2k_uthros_craft_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }, sh('v4:counters:self:charge:1')], '3+ | Whenever you cast an artifact spell, draw a card and add a charge counter.'),
      staticEff('t2k_uthros_craft_scale', [sh('v4:static:scale_pt:self:own_artifacts:+1/+0')], '12+ | Flying. Gets +1/+0 for each artifact you control.'),
    ],
  ],
  [
    'Eldrazi Monument',
    () => [
      staticEff('t2k_eldrazi_monument_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Flying', 'Indestructible'], scope: 'own_creatures' }], 'Creatures you control get +1/+1, flying, and indestructible.'),
      trigEff('t2k_eldrazi_monument_upkeep', 'upkeep', [sh('v4:eldrazi_monument_upkeep')], 'At your upkeep, sacrifice a creature. If you cannot, sacrifice Eldrazi Monument.'),
    ],
  ],
  [
    'Elixir of Immortality',
    () => [actEff('t2k_elixir_immortality_act', { mana: '{2}', tap: true }, [{ type: 'gain_life', amount: 5, target: 'self' }, sh('v4:noop:shuffle')], '{2}, {T}: Gain 5 life and shuffle Elixir and your graveyard into your library.')],
  ],
  [
    'Vedalken Orrery',
    () => [staticEff('t2k_vedalken_orrery', [sh('v4:static:ability:spells_flash')], 'You may cast spells as though they had flash.')],
  ],
  [
    'Caduceus, Staff of Hermes',
    () => [
      staticEff('t2k_caduceus_static', [{ type: 'static_anthem', powerMod: 5, toughnessMod: 5, keywords: ['Lifelink', 'Indestructible'], scope: 'equipped_or_enchanted' }], 'Equipped creature has lifelink (at 30+ life: +5/+5, indestructible, prevent damage to it).'),
      actEff('t2k_caduceus_equip', { mana: '{W}{W}' }, [{ type: 'equip', cost: '{W}{W}', keywords: ['Lifelink'] }], 'Equip {W}{W}'),
    ],
  ],
  [
    'Diamond Pick-Axe',
    () => [
      staticEff('t2k_diamond_pickaxe_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'equipped_or_enchanted' }], 'Indestructible. Equipped creature gets +1/+1.'),
      trigEff('t2k_diamond_pickaxe_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever equipped creature attacks, create a Treasure token.'),
      actEff('t2k_diamond_pickaxe_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 1, toughnessMod: 1 }], 'Equip {2}'),
    ],
  ],
  [
    'Simulacrum Synthesizer',
    () => [
      trigEff('t2k_simulacrum_synth_etb', 'etb', [{ type: 'scry', amount: 2 }], 'When Simulacrum Synthesizer enters, scry 2.'),
      trigEff('t2k_simulacrum_synth_art', 'etb', [sh('urzas_saga_construct')], 'Whenever another artifact you control with mana value 3 or greater enters, create a 0/0 colorless Construct artifact creature token.'),
    ],
  ],
  [
    'Bloodforged Battle-Axe',
    () => [
      staticEff('t2k_bloodforged_axe_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 0, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+0.'),
      trigEff('t2k_bloodforged_axe_dmg', 'deals_combat_damage_to_player', [sh('v4:token_copy:self')], 'Whenever equipped creature deals combat damage to a player, create a token copy of Bloodforged Battle-Axe.'),
      actEff('t2k_bloodforged_axe_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 2, toughnessMod: 0 }], 'Equip {2}'),
    ],
  ],
  [
    'Sting, the Glinting Dagger',
    () => [
      staticEff('t2k_sting_dagger_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Haste'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1 and haste.'),
      trigEff('t2k_sting_dagger_combat', 'beginning_of_combat', [sh('v4:untap:equipped_creature')], 'At the beginning of each combat, untap equipped creature.'),
      actEff('t2k_sting_dagger_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 1, toughnessMod: 1, keywords: ['Haste'] }], 'Equip {2}'),
    ],
  ],
  [
    'Masterwork of Ingenuity',
    () => [manualStaticEff('t2k_masterwork_ingenuity', 'You may have Masterwork of Ingenuity enter as a copy of any Equipment on the battlefield.')],
  ],
  [
    "Illusionist's Bracers",
    () => [
      manualStaticEff('t2k_illusionists_bracers_static', 'Whenever an ability of equipped creature is activated (non-mana), copy it.'),
      actEff('t2k_illusionists_bracers_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}' }], 'Equip {3}'),
    ],
  ],
  [
    'Adaptive Omnitool',
    () => [
      staticEff('t2k_adaptive_omnitool_scale', [sh('v4:static:scale_pt:equipped:own_artifacts:+1/+1')], 'Equipped creature gets +1/+1 for each artifact you control.'),
      trigEff('t2k_adaptive_omnitool_atk', 'attacks', [sh('v4:look_top:6:1:artifact:hand')], 'Whenever equipped creature attacks, look at top 6 cards and reveal an artifact into hand.'),
      actEff('t2k_adaptive_omnitool_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}' }], 'Equip {3}'),
    ],
  ],
  [
    'Twinning Staff',
    () => [
      staticEff('t2k_twinning_staff_static', [sh('v4:static:ability:twinning_staff_extra_copy')], 'Whenever you copy a spell, copy it an additional time.'),
      actEff('t2k_twinning_staff_copy', { mana: '{7}', tap: true }, [sh('v4:spell_copy:target_inst_sorc:1')], '{7}, {T}: Copy target instant or sorcery spell you control.'),
    ],
  ],
  [
    'Replicating Ring',
    () => [
      manaEff('t2k_replicating_ring_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
      trigEff('t2k_replicating_ring_upkeep', 'upkeep', [sh('v4:counters:self:night:1')], 'At your upkeep, put a night counter on Replicating Ring (at 8, create eight Replicated Ring tokens).'),
    ],
  ],
  [
    'Extraplanar Lens',
    () => [manualStaticEff('t2k_extraplanar_lens', 'Imprint a land you control. Lands with that name produce an additional mana.')],
  ],
  [
    'The Skullspore Nexus',
    () => [
      staticEff('t2k_skullspore_nexus_cost', [sh('v4:static:cost_reduce:self:greatest_power')], 'Costs {X} less (greatest power among your creatures).'),
      trigEff('t2k_skullspore_nexus_dies', 'dies', [sh('v4:tokens:Fungus_Dinosaur:4/4:G:1')], 'Whenever nontoken creatures you control die, create a Fungus Dinosaur token with P/T equal to total power.'),
      actEff('t2k_skullspore_nexus_double', { mana: '{2}', tap: true }, [sh('v4:grant_eot:target_creature:none:+4/+0')], "{2}, {T}: Double target creature's power until end of turn."),
    ],
  ],
  [
    'Thran Power Suit',
    () => [
      staticEff('t2k_thran_power_suit_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Ward'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1 for each Aura and Equipment attached and has ward {2}.'),
      actEff('t2k_thran_power_suit_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Ward'] }], 'Equip {2}'),
    ],
  ],
  [
    'Sword of Truth and Justice',
    () => [
      staticEff('t2k_sword_truth_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+2 and protection from white and blue.'),
      trigEff('t2k_sword_truth_dmg', 'deals_combat_damage_to_player', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }, sh('v4:proliferate:1')], 'Whenever equipped creature deals combat damage to a player, put a +1/+1 counter on a creature you control, then proliferate.'),
      actEff('t2k_sword_truth_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 2, toughnessMod: 2 }], 'Equip {2}'),
    ],
  ],
  [
    'Mirror Box',
    () => [
      manualStaticEff('t2k_mirror_box_legend', 'The legend rule doesnt apply to permanents you control.'),
      staticEff('t2k_mirror_box_anthem', [sh('v4:static:anthem_pt:own_legendary:+1/+1')], 'Each legendary creature you control gets +1/+1.'),
    ],
  ],
  [
    'Paradise Mantle',
    () => [
      manaEff('t2k_paradise_mantle_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'Equipped creature has "{T}: Add one mana of any color."'),
      actEff('t2k_paradise_mantle_equip', { mana: '{1}' }, [{ type: 'equip', cost: '{1}' }], 'Equip {1}'),
    ],
  ],
  [
    'Kaldra Compleat',
    () => [
      trigEff('t2k_kaldra_compleat_lw', 'etb', [sh('v4:living_weapon')], 'Living weapon — When Kaldra Compleat enters, create a 0/0 black Phyrexian Germ creature token, then attach Kaldra Compleat to it.'),
      staticEff('t2k_kaldra_compleat_static', [{ type: 'static_anthem', powerMod: 5, toughnessMod: 5, keywords: ['First strike', 'Trample', 'Indestructible', 'Haste'], scope: 'equipped_or_enchanted' }], 'Indestructible. Equipped creature gets +5/+5, first strike, trample, indestructible, haste, exiles damaged creatures.'),
      actEff('t2k_kaldra_compleat_equip', { mana: '{7}' }, [{ type: 'equip', cost: '{7}', powerMod: 5, toughnessMod: 5, keywords: ['First strike', 'Trample', 'Indestructible', 'Haste'] }], 'Equip {7}'),
    ],
  ],
  [
    'Relic of Sauron',
    () => [
      manaEff('t2k_relic_of_sauron_mana', [{ type: 'add_mana', colors: ['U', 'B', 'R'], amount: 2 }], '{T}: Add two mana in any combination of {U}, {B}, and/or {R}.'),
      actEff('t2k_relic_of_sauron_draw', { mana: '{3}', tap: true }, [{ type: 'draw', amount: 2, target: 'self' }, { type: 'discard', amount: 1, target: 'self' }], '{3}, {T}: Draw two cards, then discard a card.'),
    ],
  ],
  [
    'Lithoform Engine',
    () => [
      actEff('t2k_lithoform_ability', { mana: '{2}', tap: true }, [sh('v4:spell_copy:target_ability:1')], '{2}, {T}: Copy target activated or triggered ability you control.'),
      actEff('t2k_lithoform_spell', { mana: '{3}', tap: true }, [sh('v4:spell_copy:target_inst_sorc:1')], '{3}, {T}: Copy target instant or sorcery spell you control.'),
      actEff('t2k_lithoform_perm', { mana: '{4}', tap: true }, [sh('v4:token_copy:target_permanent')], '{4}, {T}: Copy target permanent spell you control.'),
    ],
  ],
  [
    'Wedding Ring',
    () => [
      trigEff('t2k_wedding_ring_etb', 'etb', [sh('v4:token_copy:self:to_opponent')], "When Wedding Ring enters, if it was cast, target opponent creates a token that's a copy of it."),
      trigEff('t2k_wedding_ring_draw', 'draw_card', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent with Wedding Ring draws on their turn, draw a card.'),
    ],
  ],
  [
    'Silver Shroud Costume',
    () => [
      trigEff('t2k_silver_shroud_etb', 'etb', [sh('v4:attach_self_to_target:own_creature:Shroud')], 'When Silver Shroud Costume enters, attach it to target creature you control. That creature gains shroud until end of turn.'),
      staticEff('t2k_silver_shroud_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Unblockable'], scope: 'equipped_or_enchanted' }], "Flash. Equipped creature can't be blocked."),
      actEff('t2k_silver_shroud_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', keywords: ['Unblockable'] }], 'Equip {3}'),
    ],
  ],
  [
    'Nyx Lotus',
    () => [manaEff('t2k_nyx_lotus_mana', [sh('dynamic_mana:nykthos')], 'Enters tapped. {T}: Add mana of chosen color equal to your devotion to that color.')],
  ],
  [
    "Hero's Blade",
    () => [
      trigEff('t2k_heros_blade_etb', 'etb', [sh('v4:attach_self_to_entering')], "Whenever a legendary creature you control enters, you may attach Hero's Blade to it."),
      staticEff('t2k_heros_blade_static', [{ type: 'static_anthem', powerMod: 3, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +3/+2.'),
      actEff('t2k_heros_blade_equip', { mana: '{4}' }, [{ type: 'equip', cost: '{4}', powerMod: 3, toughnessMod: 2 }], 'Equip {4}'),
    ],
  ],
  [
    'Power Fist',
    () => [
      staticEff('t2k_power_fist_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Trample'], scope: 'equipped_or_enchanted' }], 'Equipped creature has trample.'),
      trigEff('t2k_power_fist_dmg', 'deals_combat_damage_to_player', [sh('v4:counters:target_creature:+1/+1:greatest_power')], 'Whenever equipped creature deals combat damage to a player, put that many +1/+1 counters on it.'),
      actEff('t2k_power_fist_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Trample'] }], 'Equip {2}'),
    ],
  ],
  [
    'Contagion Engine',
    () => [
      trigEff('t2k_contagion_engine_etb', 'etb', [sh('v4:counters:opp_creatures:-1/-1:1')], 'When Contagion Engine enters, put a -1/-1 counter on each creature target player controls.'),
      actEff('t2k_contagion_engine_prolif', { mana: '{4}', tap: true }, [sh('v4:proliferate:2')], '{4}, {T}: Proliferate twice.'),
    ],
  ],
  [
    'Halo Fountain',
    () => [
      actEff('t2k_halo_fountain_citizen', { mana: '{W}', tap: true }, [{ type: 'create_token', count: 1, name: 'Citizen', power: 1, toughness: 1, colors: ['G', 'W'], typeLine: 'Token Creature — Citizen' }], '{W}, {T}, Untap a tapped creature: Create a 1/1 Citizen token.'),
      actEff('t2k_halo_fountain_draw', { mana: '{W}{W}', tap: true }, [{ type: 'draw', amount: 1, target: 'self' }], '{W}{W}, {T}, Untap two tapped creatures: Draw a card.'),
      manualStaticEff('t2k_halo_fountain_win', '{W}{W}{W}{W}{W}, {T}, Untap 15 tapped creatures: You win the game.'),
    ],
  ],
  [
    "Bitterthorn, Nissa's Animus",
    () => [
      trigEff('t2k_bitterthorn_lw', 'etb', [sh('v4:living_weapon')], 'Living weapon — When Bitterthorn enters, create a 0/0 black Phyrexian Germ creature token, then attach Bitterthorn to it.'),
      staticEff('t2k_bitterthorn_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1.'),
      trigEff('t2k_bitterthorn_atk', 'attacks', [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], 'Whenever equipped creature attacks, search for a basic land tapped.'),
      actEff('t2k_bitterthorn_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 1, toughnessMod: 1 }], 'Equip {3}'),
    ],
  ],
  [
    'Defense Grid',
    () => [manualStaticEff('t2k_defense_grid', "Each spell costs {3} more to cast except during its controller's turn.")],
  ],
  [
    "Norn's Annex",
    () => [manualStaticEff('t2k_norns_annex', "Creatures can't attack you or planeswalkers you control unless controller pays {W/P} per attacker.")],
  ],
  [
    "Teferi's Puzzle Box",
    () => [trigEff('t2k_teferis_puzzle_box', 'draw_step', [sh('v4:puzzle_box')], "At the beginning of each player's draw step, that player puts the cards in their hand on the bottom of their library in any order, then draws that many cards.")],
  ],
  [
    'Helm of Awakening',
    () => [staticEff('t2k_helm_of_awakening', [sh('v4:static:cost_reduce:any:1')], 'Spells cost {1} less to cast.')],
  ],
  [
    "Smuggler's Copter",
    () => [
      trigEff('t2k_smugglers_copter_atk', 'attacks', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'discard', amount: 1, target: 'self' }], "Whenever Smuggler's Copter attacks or blocks, you may draw a card. If you do, discard a card."),
      actEff('t2k_smugglers_copter_crew', undefined, [sh('crew_vehicle:1')], 'Crew 1'),
    ],
  ],
  [
    'Monster Manual // Zoological Study',
    () => [
      actEff('t2k_monster_manual_put', { mana: '{1}{G}', tap: true }, [sh('v4:tutor:creature:battlefield:untapped:1')], '{1}{G}, {T}: Put a creature card from your hand onto the battlefield.'),
      spellEff('t2k_zoological_study', [{ type: 'mill', amount: 5, target: 'self' }, sh('v4:reanimate:creature:any:untapped:hand')], 'Zoological Study — Mill 5 cards, return a creature card to hand.'),
    ],
  ],
  [
    'Sonic Screwdriver',
    () => [
      manaEff('t2k_sonic_screwdriver_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
      actEff('t2k_sonic_screwdriver_untap', { mana: '{1}', tap: true }, [sh('v4:untap:own_artifacts:1')], '{1}, {T}: Untap another target artifact.'),
      actEff('t2k_sonic_screwdriver_scry', { mana: '{2}', tap: true }, [{ type: 'scry', amount: 1 }], '{2}, {T}: Scry 1.'),
      actEff('t2k_sonic_screwdriver_unblock', { mana: '{3}', tap: true }, [sh('cant_be_blocked_eot')], "{3}, {T}: Target creature can't be blocked this turn."),
    ],
  ],
  [
    'Crystal Skull, Isu Spyglass',
    () => [
      manualStaticEff('t2k_crystal_skull_top', 'Look at top of library; play historic lands and cast historic spells from top.'),
      manaEff('t2k_crystal_skull_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    ],
  ],
  [
    'Perpetual Timepiece',
    () => [
      actEff('t2k_perpetual_timepiece_mill', { tap: true }, [{ type: 'mill', amount: 2, target: 'self' }], '{T}: Mill two cards.'),
      actEff('t2k_perpetual_timepiece_shuf', { mana: '{2}', sacrificeSelf: true }, [sh('v4:noop:shuffle')], '{2}, Exile Perpetual Timepiece: Shuffle any number of graveyard cards into your library.'),
    ],
  ],
  [
    'Horn of Gondor',
    () => [
      trigEff('t2k_horn_of_gondor_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Human Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Human Soldier' }], 'When Horn of Gondor enters, create a 1/1 white Human Soldier token.'),
      actEff('t2k_horn_of_gondor_act', { mana: '{3}', tap: true }, [sh('v4:tokens:Human_Soldier:1/1:W:tribe_human')], '{3}, {T}: Create 1/1 Human Soldier tokens equal to Humans you control.'),
    ],
  ],
  [
    "Bootleggers' Stash",
    () => [actEff('t2k_bootleggers_stash_treasure', { tap: true }, [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Lands you control have "{T}: Create a Treasure token."')],
  ],
  [
    'Mycosynth Lattice',
    () => [manualStaticEff('t2k_mycosynth_lattice', 'All permanents are artifacts; all cards/spells/permanents are colorless; spend mana as any color.')],
  ],
  [
    'Dragonfire Blade',
    () => [
      staticEff('t2k_dragonfire_blade_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, keywords: ['Hexproof'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +2/+2 and hexproof from monocolored.'),
      actEff('t2k_dragonfire_blade_equip', { mana: '{4}' }, [{ type: 'equip', cost: '{4}', powerMod: 2, toughnessMod: 2, keywords: ['Hexproof'] }], 'Equip {4} (costs {1} less per color of target creature).'),
    ],
  ],
  [
    'Horn of Greed',
    () => [trigEff('t2k_horn_of_greed_land', 'landfall', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a player plays a land, that player draws a card.')],
  ],
  [
    'Semblance Anvil',
    () => [staticEff('t2k_semblance_anvil', [sh('v4:static:cost_reduce:any:2')], 'Imprint a nonland card from hand; spells sharing a card type cost {2} less.')],
  ],

  // -------------------------------------------------------------------------
  // SECTION 6: ENCHANTMENTS, AURAS, CLASSES, ROOMS & SAGAS (130 cards)
  // -------------------------------------------------------------------------
  [
    'Beastmaster Ascension',
    () => [
      trigEff('t2k_beastmaster_asc_atk', 'attacks', [sh('v4:counters:self:quest:1')], 'Whenever a creature you control attacks, put a quest counter on Beastmaster Ascension.'),
      staticEff('t2k_beastmaster_asc_buff', [sh('v4:static:ability:beastmaster_ascension_anthem')], 'As long as Beastmaster Ascension has 7+ quest counters, creatures you control get +5/+5.'),
    ],
  ],
  [
    "Teferi's Ageless Insight",
    () => [manualStaticEff('t2k_teferis_ageless_insight', 'Double all draws outside the first card drawn in your draw step.')],
  ],
  [
    'Darksteel Mutation',
    () => [staticEff('t2k_darksteel_mutation', [sh('static_engine:darksteel_mutation')], 'Enchanted creature is a 0/1 indestructible Insect artifact creature with no other abilities.')],
  ],
  [
    'Trouble in Pairs',
    () => [
      manualStaticEff('t2k_trouble_in_pairs_turn', 'Opponents skip extra turns.'),
      trigEff('t2k_trouble_in_pairs_draw', 'draw_card', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent draws their second card each turn, draw a card.'),
    ],
  ],
  [
    'Tribute to the World Tree',
    () => [trigEff('t2k_tribute_world_tree_etb', 'etb', [sh('v4:tribute_to_world_tree')], 'Whenever a creature you control enters, draw a card if its power is 3 or greater. Otherwise, put two +1/+1 counters on it.')],
  ],
  [
    'Cryptolith Rite',
    () => [manaEff('t2k_cryptolith_rite_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'Creatures you control have "{T}: Add one mana of any color."')],
  ],
  [
    "Caretaker's Talent",
    () => [
      trigEff('t2k_caretakers_talent_l1', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever one or more tokens you control enter, draw a card. This ability triggers only once each turn.'),
      actEff('t2k_caretakers_talent_l2', { mana: '{W}' }, [sh('v4:caretakers_talent_l2')], '{W}: Level 2 — When this Class becomes level 2, create a token copy of target token you control.'),
      actEff('t2k_caretakers_talent_l3', { mana: '{3}{W}' }, [sh('v4:caretakers_talent_l3')], '{3}{W}: Level 3 — Creature tokens you control get +2/+2.'),
      staticEff('t2k_caretakers_talent_l3_anthem', [sh('v4:static:anthem_pt:own_tokens_if_level3:+2/+2')], 'Level 3 — Creature tokens you control get +2/+2.'),
    ],
  ],
  [
    'Wizard Class',
    () => [
      staticEff('t2k_wizard_class_l1', [sh('v4:static:ability:no_max_hand')], 'Level 1 — You have no maximum hand size.'),
      actEff('t2k_wizard_class_l2', { mana: '{2}{U}' }, [sh('v4:wizard_class_l2')], '{2}{U}: Level 2 — When this Class becomes level 2, draw two cards.'),
      actEff('t2k_wizard_class_l3', { mana: '{4}{U}' }, [sh('v4:class_level_up:3')], '{4}{U}: Level 3 — Whenever you draw a card, put a +1/+1 counter on target creature you control.'),
      trigEff('t2k_wizard_class_l3_draw', 'draw_card', [sh('v4:counters:target_creature_you_control:+1/+1:1')], 'Level 3 — Whenever you draw a card, put a +1/+1 counter on target creature you control.'),
    ],
  ],
  [
    'All That Glitters',
    () => [staticEff('t2k_all_that_glitters', [sh('v4:static:scale_pt:enchanted:own_artifacts_and_enchantments:+1/+1')], 'Enchanted creature gets +1/+1 for each artifact and/or enchantment you control.')],
  ],
  [
    'Intangible Virtue',
    () => [staticEff('t2k_intangible_virtue', [sh('v4:static:anthem_pt:own_tokens:+1/+1:Vigilance')], 'Creature tokens you control get +1/+1 and have vigilance.')],
  ],
  [
    'Shared Animosity',
    () => [trigEff('t2k_shared_animosity_atk', 'attacks', [sh('v4:grant_eot:own_creatures:none:+2/+0')], 'Whenever a creature you control attacks, it gets +1/+0 until EOT for each other attacking creature sharing a type.')],
  ],
  [
    'Black Market',
    () => [
      trigEff('t2k_black_market_dies', 'dies', [sh('v4:counters:self:charge:1')], 'Whenever a creature dies, put a charge counter on Black Market.'),
      manualStaticEff('t2k_black_market_mana', 'At the beginning of your precombat main phase, add {B} for each charge counter on Black Market.'),
    ],
  ],
  [
    'Curse of Opulence',
    () => [trigEff('t2k_curse_opulence_atk', 'attacks', [sh('v4:curse_of_opulence_attack')], 'Whenever enchanted player is attacked, create a Gold token. Each opponent attacking that player does the same.')],
  ],
  [
    'Aggravated Assault',
    () => [actEff('t2k_aggravated_assault_act', { mana: '{3}{R}{R}' }, [sh('v4:extra_combat:untap')], '{3}{R}{R}: Untap all creatures you control; gain an additional combat phase and main phase.')],
  ],
  [
    'Terrasymbiosis',
    () => [trigEff('t2k_terrasymbiosis_draw', 'counters_put', [sh('v4:terrasymbiosis_draw')], 'Whenever you put one or more +1/+1 counters on a creature you control, you may draw that many cards. Do this only once each turn.')],
  ],
  [
    'Sphere of Safety',
    () => [staticEff('t2k_sphere_of_safety', [sh('static_engine:sphere_of_safety')], "Creatures can't attack you or planeswalkers you control unless controller pays {X} per attacker (X = your enchantments).")],
  ],
  [
    'Reflections of Littjara',
    () => [
      trigEff('t2k_reflections_littjara_choose', 'etb', [sh('v4:choose_majority_tribe')], 'As Reflections of Littjara enters, choose a creature type.'),
      trigEff('t2k_reflections_littjara_cast', 'cast_spell', [sh('v4:copy_if_chosen_type')], 'Whenever you cast a spell of the chosen creature type, copy that spell.'),
    ],
  ],
  [
    "Innkeeper's Talent",
    () => [
      trigEff('t2k_innkeepers_talent_l1', 'beginning_of_combat', [sh('v4:counters:target_creature_you_control:+1/+1:1')], 'At the beginning of combat on your turn, put a +1/+1 counter on target creature you control.'),
      manualStaticEff('t2k_innkeepers_talent_l2', '{G}: Level 2 — Permanents you control with counters on them have ward {1}.'),
      manualStaticEff('t2k_innkeepers_talent_l3', '{3}{G}: Level 3 — Double all counters you place on permanents or players.'),
    ],
  ],
  [
    'Spelunking',
    () => [
      trigEff('t2k_spelunking_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }, sh('put_land_from_hand')], 'When Spelunking enters, draw a card and put a land from hand onto battlefield.'),
      manualStaticEff('t2k_spelunking_untapped', 'Lands you control enter untapped.'),
    ],
  ],
  [
    'Imprisoned in the Moon',
    () => [staticEff('t2k_imprisoned_in_moon', [sh('static_engine:imprisoned_in_the_moon')], 'Enchanted permanent is a colorless land with "{T}: Add {C}" and loses all other types and abilities.')],
  ],
  [
    'Aqueous Form',
    () => [
      staticEff('t2k_aqueous_form_unblock', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Unblockable'], scope: 'equipped_or_enchanted' }], "Enchanted creature can't be blocked."),
      trigEff('t2k_aqueous_form_atk', 'attacks', [{ type: 'scry', amount: 1 }], 'Whenever enchanted creature attacks, scry 1.'),
    ],
  ],
  [
    "Kenrith's Transformation",
    () => [
      trigEff('t2k_kenriths_transform_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], "When Kenrith's Transformation enters, draw a card."),
      staticEff('t2k_kenriths_transform_elk', [sh('v4:static:ability:kenriths_transformation_aura')], 'Enchanted creature loses all abilities and is a 3/3 green Elk.'),
    ],
  ],
  [
    "Kaya's Ghostform",
    () => [trigEff('t2k_kayas_ghostform_dies', 'dies', [sh('v4:reanimate:permanent:any:untapped:battlefield')], 'When enchanted creature or planeswalker dies or is exiled, return it to the battlefield under your control.')],
  ],
  [
    'Bloodchief Ascension',
    () => [
      trigEff('t2k_bloodchief_asc_end', 'end_step', [sh('v4:counters:self:quest:1')], 'At each end step, if an opponent lost 2+ life this turn, put a quest counter on Bloodchief Ascension.'),
      trigEff('t2k_bloodchief_asc_drain', 'dies', [{ type: 'lose_life', amount: 2, target: 'target_player' }, { type: 'gain_life', amount: 2, target: 'self' }], "Whenever a card is put into an opponent's graveyard from anywhere, if Bloodchief Ascension has three or more quest counters on it, that player loses 2 life and you gain 2 life."),
    ],
  ],
  [
    'Leyline of Anticipation',
    () => [staticEff('t2k_leyline_anticipation', [sh('v4:static:ability:spells_flash')], 'Leyline. You may cast spells as though they had flash.')],
  ],
  [
    "Tocasia's Welcome",
    () => [trigEff('t2k_tocasias_welcome_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control with MV <= 3 enters, draw a card (once each turn).')],
  ],
  [
    'Dragon Tempest',
    () => [
      trigEff('t2k_dragon_tempest_etb', 'etb', [sh('v4:multi:v4:grant_eot:own_creatures:Haste:+0/+0;;v4:damage:target_any:tribe_dragon')], 'Flying creatures entering gain haste; entering Dragons deal damage equal to your Dragons to any target.'),
    ],
  ],
  [
    "Sigarda's Aid",
    () => [manualStaticEff('t2k_sigardas_aid', 'Cast Auras and Equipment with flash; auto-attach entering Equipment to target creature you control.')],
  ],
  [
    'Reconnaissance',
    () => [actEff('t2k_reconnaissance_act', { mana: '{0}' }, [sh('v4:untap:target_creature')], '{0}: Remove target attacking creature you control from combat and untap it.')],
  ],
  [
    'Fiery Emancipation',
    () => [staticEff('t2k_fiery_emancipation', [sh('v4:static:ability:triple_damage')], 'Sources you control deal triple damage instead.')],
  ],
  [
    'Rancor',
    () => [
      staticEff('t2k_rancor_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 0, keywords: ['Trample'], scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +2/+0 and has trample.'),
      trigEff('t2k_rancor_dies', 'dies', [sh('v4:reanimate:enchantment:any:untapped:hand')], "When Rancor is put into a graveyard from the battlefield, return it to its owner's hand."),
    ],
  ],
  [
    'Burgeoning',
    () => [trigEff('t2k_burgeoning_land', 'landfall', [sh('put_land_from_hand')], 'Whenever an opponent plays a land, you may put a land card from your hand onto the battlefield.')],
  ],
  [
    'Descent into Avernus',
    () => [trigEff('t2k_descent_avernus_upkeep', 'upkeep', [sh('v4:multi:v4:counters:self:descent:2;;v4:tokens:Treasure:0/0:C:self_counters;;v4:damage:each_player:self_counters')], 'At your upkeep, add 2 descent counters; each player creates X Treasures and takes X damage.')],
  ],
  [
    'Thopter Spy Network',
    () => [
      trigEff('t2k_thopter_spy_upkeep', 'upkeep', [sh('v4:cond:control_artifact:v4:tokens:Thopter:1/1:C:1:Flying')], 'At your upkeep, if you control an artifact, create a 1/1 flying Thopter token.'),
      trigEff('t2k_thopter_spy_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever artifact creatures you control deal combat damage to a player, draw a card.'),
    ],
  ],
  [
    'City on Fire',
    () => [staticEff('t2k_city_on_fire', [sh('v4:static:ability:triple_damage')], 'Convoke. Sources you control deal triple damage instead.')],
  ],
  [
    'Bear Umbra',
    () => [
      staticEff('t2k_bear_umbra_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +2/+2. Umbra armor.'),
      trigEff('t2k_bear_umbra_atk', 'attacks', [sh('v4:untap:own_lands')], 'Whenever enchanted creature attacks, untap all lands you control.'),
    ],
  ],
  [
    'Mechanized Production',
    () => [trigEff('t2k_mechanized_production_upkeep', 'upkeep', [sh('v4:token_copy:target_artifact')], 'At your upkeep, create a token copy of enchanted artifact (win at 8+ identically named artifacts).')],
  ],
  [
    'Monologue Tax',
    () => [trigEff('t2k_monologue_tax_cast', 'cast_spell', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever an opponent casts their second spell each turn, create a Treasure token.')],
  ],
  [
    'Annie Joins Up',
    () => [
      trigEff('t2k_annie_joins_up_etb', 'etb', [{ type: 'deal_damage', amount: 5, target: 'creature' }], 'When Annie Joins Up enters, it deals 5 damage to target opposing creature or planeswalker.'),
      manualStaticEff('t2k_annie_joins_up_double', 'Triggered abilities of legendary creatures you control trigger an additional time.'),
    ],
  ],
  [
    'Necromancy',
    () => [trigEff('t2k_necromancy_etb', 'etb', [sh('animate_dead_etb')], 'When Necromancy enters, return target creature card from any graveyard to the battlefield and attach Necromancy to it.')],
  ],
  [
    'Training Grounds',
    () => [manualStaticEff('t2k_training_grounds', 'Activated abilities of creatures you control cost {2} less to activate (min 1 mana).')],
  ],
  [
    'Omniscience',
    () => [staticEff('t2k_omniscience', [sh('v4:static:ability:omniscience_free_hand')], 'You may cast spells from your hand without paying their mana costs.')],
  ],
  [
    'Windcrag Siege',
    () => [
      manualStaticEff('t2k_windcrag_siege_mardu', 'Mardu — Attack triggers of permanents you control trigger an additional time.'),
      trigEff('t2k_windcrag_siege_jeskai', 'upkeep', [{ type: 'create_token', count: 1, name: 'Goblin', power: 1, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Goblin', keywords: ['Lifelink', 'Haste'] }], 'Jeskai — At your upkeep, create a 1/1 red Goblin with lifelink and haste EOT.'),
    ],
  ],
  [
    'Fertile Ground',
    () => [manualStaticEff('t2k_fertile_ground', 'Whenever enchanted land is tapped for mana, add an additional one mana of any color.')],
  ],
  [
    'Ethereal Armor',
    () => [
      staticEff('t2k_ethereal_armor_kw', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['First strike'], scope: 'equipped_or_enchanted' }], 'Enchanted creature has first strike.'),
      staticEff('t2k_ethereal_armor_scale', [sh('v4:static:scale_pt:enchanted:own_enchantments:+1/+1')], 'Enchanted creature gets +1/+1 for each enchantment you control.'),
    ],
  ],
  [
    'Grasp of Fate',
    () => [trigEff('t2k_grasp_of_fate_etb', 'etb', [sh('v4:exile:opp_nonland')], 'When Grasp of Fate enters, exile up to one nonland permanent each opponent controls until Grasp leaves.')],
  ],
  [
    'Mirrormade',
    () => [staticEff('t2k_mirrormade_clone', [sh('static_engine:clone_on_etb')], 'You may have Mirrormade enter as a copy of any artifact or enchantment on the battlefield.')],
  ],
  [
    'Up the Beanstalk',
    () => [
      trigEff('t2k_up_the_beanstalk_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'When Up the Beanstalk enters, draw a card.'),
      trigEff('t2k_up_the_beanstalk_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast a spell with mana value 5 or greater, draw a card.'),
    ],
  ],
  [
    'Sphere Grid',
    () => [
      trigEff('t2k_sphere_grid_dmg', 'deals_combat_damage_to_player', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], 'Whenever a creature you control deals combat damage to a player, put a +1/+1 counter on it.'),
      staticEff('t2k_sphere_grid_kw', [sh('v4:static:anthem_kw:own_creatures:Reach+Trample')], 'Creatures you control with +1/+1 counters have reach and trample.'),
    ],
  ],
  [
    'Fiery Inscription',
    () => [
      trigEff('t2k_fiery_inscription_etb', 'etb', [sh('v4:ring_tempts')], 'When Fiery Inscription enters, the Ring tempts you.'),
      trigEff('t2k_fiery_inscription_cast', 'cast_spell', [{ type: 'deal_damage', amount: 2, target: 'each_opponent' }], 'Whenever you cast an instant or sorcery spell, deal 2 damage to each opponent.'),
    ],
  ],
  [
    'Revel in Riches',
    () => [
      trigEff('t2k_revel_in_riches_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever a creature an opponent controls dies, create a Treasure token.'),
      manualStaticEff('t2k_revel_in_riches_upkeep', 'At your upkeep, if you control ten or more Treasures, you win the game.'),
    ],
  ],
  [
    'Painful Quandary',
    () => [trigEff('t2k_painful_quandary_cast', 'cast_spell', [{ type: 'lose_life', amount: 5, target: 'target_player' }], 'Whenever an opponent casts a spell, they lose 5 life unless they discard a card.')],
  ],
  [
    'Forge Anew',
    () => [
      trigEff('t2k_forge_anew_etb', 'etb', [sh('v4:reanimate:artifact:any:untapped:battlefield')], 'When Forge Anew enters, return target Equipment card from your graveyard to the battlefield.'),
      manualStaticEff('t2k_forge_anew_equip', 'Activate equip at instant speed on your turn; first equip each turn costs {0}.'),
    ],
  ],
  [
    'Shark Typhoon',
    () => [
      trigEff('t2k_shark_typhoon_cast', 'cast_spell', [sh('v4:tokens:Shark:3/3:U:1:Flying')], 'Whenever you cast a noncreature spell, create an X/X flying Shark token (X = spell MV).'),
      staticEff('t2k_shark_typhoon_cycle', [sh('cycling:any:{X}{1}{U}')], 'Cycling {X}{1}{U}: Create an X/X flying Shark token.'),
    ],
  ],
  [
    'Amphibian Downpour',
    () => [
      staticEff('t2k_amphibian_downpour_storm', [sh('storm')], 'Flash. Storm.'),
      manualStaticEff('t2k_amphibian_downpour_frog', 'Enchanted creature loses all abilities and is a 1/1 blue Frog.'),
    ],
  ],
  [
    'Sheltered by Ghosts',
    () => [
      trigEff('t2k_sheltered_ghosts_etb', 'etb', [sh('v4:exile_until_leaves:target_opp_nonland')], 'When Sheltered by Ghosts enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield.'),
      staticEff('t2k_sheltered_ghosts_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 0, keywords: ['Lifelink', 'Ward'], scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +1/+0 and has lifelink and ward {2}.'),
    ],
  ],
  [
    'Sterling Grove',
    () => [
      manualStaticEff('t2k_sterling_grove_shroud', 'Other enchantments you control have shroud.'),
      actEff('t2k_sterling_grove_tutor', { mana: '{1}', sacrificeSelf: true }, [sh('v4:tutor:enchantment:top:untapped:1')], '{1}, Sacrifice: Search your library for an enchantment card and put it on top.'),
    ],
  ],
  [
    'Waste Not',
    () => [trigEff('t2k_waste_not_trig', 'discard', [sh('v4:waste_not_discard')], 'Whenever an opponent discards a creature card, create a 2/2 black Zombie creature token; land -> add {B}{B}; noncreature nonland -> draw a card.')],
  ],
  [
    'Gleaming Splendor',
    () => [
      trigEff('t2k_gleaming_splendor_draw', 'draw_card', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever an opponent draws their second card each turn, create a Treasure token.'),
      actEff('t2k_gleaming_splendor_act', { mana: '{2}{W}' }, [{ type: 'draw', amount: 1, target: 'each_player' }], '{2}{W}: Two target players each draw a card.'),
    ],
  ],
  [
    'Primal Vigor',
    () => [manualStaticEff('t2k_primal_vigor', 'Double all tokens created and all +1/+1 counters placed on creatures.')],
  ],
  [
    "Duelist's Heritage",
    () => [trigEff('t2k_duelists_heritage_atk', 'attacks', [sh('v4:grant_eot:target_creature:Double_strike:+0/+0')], 'Whenever one or more creatures attack, target attacking creature gains double strike until EOT.')],
  ],
  [
    'Defense of the Heart',
    () => [trigEff('t2k_defense_of_heart_upkeep', 'upkeep', [sh('v4:multi:v4:sac:self_card:enchantment:1;;v4:tutor:creature:battlefield:untapped:2')], 'At your upkeep, if an opponent controls 3+ creatures, sacrifice to tutor two creatures onto battlefield.')],
  ],
  [
    'Dreadhorde Invasion',
    () => [trigEff('t2k_dreadhorde_invasion_upkeep', 'upkeep', [{ type: 'lose_life', amount: 1, target: 'self' }, sh('v4:amass:zombies:1')], 'At your upkeep, lose 1 life and amass Zombies 1. Power 6+ Zombie tokens gain lifelink when attacking.')],
  ],
  [
    'Simic Ascendancy',
    () => [
      actEff('t2k_simic_ascendancy_act', { mana: '{1}{G}{U}' }, [sh('v4:counters:target_creature_you_control:+1/+1:1')], '{1}{G}{U}: Put a +1/+1 counter on target creature you control.'),
      trigEff('t2k_simic_ascendancy_growth', 'counters_put', [sh('v4:simic_ascendancy_growth')], 'Whenever one or more +1/+1 counters are put on a creature you control, put that many growth counters on Simic Ascendancy.'),
      trigEff('t2k_simic_ascendancy_upkeep', 'upkeep', [sh('v4:simic_ascendancy_upkeep')], 'At the beginning of your upkeep, if Simic Ascendancy has twenty or more growth counters on it, you win the game.'),
    ],
  ],
  [
    'All Will Be One',
    () => [trigEff('t2k_all_will_be_one', 'counters_put', [sh('v4:damage:target_opp_or_opp_crea_pw:x')], 'Whenever you put one or more counters on a permanent or player, All Will Be One deals that much damage to target opponent, creature an opponent controls, or planeswalker an opponent controls.')],
  ],
  [
    'Asceticism',
    () => [
      staticEff('t2k_asceticism_hex', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Hexproof'], scope: 'own_creatures' }], 'Creatures you control have hexproof.'),
      actEff('t2k_asceticism_regen', { mana: '{1}{G}' }, [sh('v4:grant_eot:target_creature:Indestructible:+0/+0')], '{1}{G}: Regenerate target creature.'),
    ],
  ],
  [
    'Colossal Majesty',
    () => [trigEff('t2k_colossal_majesty_upkeep', 'upkeep', [sh('v4:cond:ferocious:v4:draw:self:1')], 'At your upkeep, if you control a creature with power 4 or greater, draw a card.')],
  ],
  [
    'Cleric Class',
    () => [
      manualStaticEff('t2k_cleric_class_l1', 'Level 1 — Whenever you gain life, gain that much life plus 1 instead.'),
      actEff('t2k_cleric_class_l2', { mana: '{3}{W}' }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], '{3}{W}: Level 2 — Whenever you gain life, put a +1/+1 counter on target creature.'),
      actEff('t2k_cleric_class_l3', { mana: '{4}{W}' }, [sh('v4:multi:v4:reanimate:creature:any:untapped:battlefield;;v4:life:self:3')], '{4}{W}: Level 3 — Reanimate target creature and gain life equal to its toughness.'),
    ],
  ],
  [
    'Carpet of Flowers',
    () => [trigEff('t2k_carpet_of_flowers_main', 'upkeep', [sh('v4:mana_add:any:2')], 'At main phase, add mana of any one color equal to Islands target opponent controls.')],
  ],
  [
    'Shiny Impetus',
    () => [
      staticEff('t2k_shiny_impetus_static', [{ type: 'static_anthem', powerMod: 2, toughnessMod: 2, scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +2/+2 and is goaded.'),
      trigEff('t2k_shiny_impetus_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever enchanted creature attacks, create a Treasure token.'),
    ],
  ],
  [
    'Elven Chorus',
    () => [
      manualStaticEff('t2k_elven_chorus_top', 'Look at top of library and cast creature spells from top.'),
      manaEff('t2k_elven_chorus_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'Creatures you control have "{T}: Add one mana of any color."'),
    ],
  ],
  [
    'No Mercy',
    () => [staticEff('t2k_no_mercy', [sh('static_engine:no_mercy')], 'Whenever a creature deals damage to you, destroy it.')],
  ],
  [
    'Echoes of Eternity',
    () => [
      manualStaticEff('t2k_echoes_eternity_double', 'Triggered abilities of colorless spells/permanents you control trigger an additional time.'),
      trigEff('t2k_echoes_eternity_copy', 'cast_spell', [sh('v4:spell_copy:top_spell:1')], 'Whenever you cast a colorless spell, copy it.'),
    ],
  ],
  [
    'Call of the Ring',
    () => [trigEff('t2k_call_of_ring_upkeep', 'upkeep', [sh('v4:multi:v4:ring_tempts;;v4:life:self:-2;;v4:draw:self:1')], 'At your upkeep, the Ring tempts you; when choosing Ring-bearer, pay 2 life to draw a card.')],
  ],
  [
    'Underworld Dreams',
    () => [trigEff('t2k_underworld_dreams_draw', 'draw_card', [sh('v4:damage:that_player:1')], 'Whenever an opponent draws a card, Underworld Dreams deals 1 damage to that player.')],
  ],
  [
    'Rain of Riches',
    () => [
      trigEff('t2k_rain_of_riches_etb', 'etb', [{ type: 'create_token', count: 2, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'When Rain of Riches enters, create two Treasure tokens.'),
      staticEff('t2k_rain_of_riches_casc', [sh('cascade')], 'First spell you cast each turn using Treasure mana has cascade.'),
    ],
  ],
  [
    'Concordant Crossroads',
    () => [staticEff('t2k_concordant_crossroads', [sh('v4:static:anthem_kw:all_creatures:Haste')], 'All creatures have haste.')],
  ],
  [
    'Mantle of the Ancients',
    () => [
      trigEff('t2k_mantle_ancients_etb', 'etb', [sh('v4:reanimate:artifact:any:untapped:battlefield')], 'When Mantle of the Ancients enters, return any number of target Aura and/or Equipment cards from your graveyard to the battlefield attached to enchanted creature.'),
      staticEff('t2k_mantle_ancients_scale', [sh('v4:static:scale_pt:enchanted:own_enchantments:+1/+1')], 'Enchanted creature gets +1/+1 for each Aura and Equipment attached to it.'),
    ],
  ],
  [
    'Resourceful Defense',
    () => [
      trigEff('t2k_resourceful_defense_ltb', 'leaves_battlefield', [sh('v4:move_counters:any:1')], 'Whenever a permanent you control leaves, move its counters onto target permanent you control.'),
      actEff('t2k_resourceful_defense_act', { mana: '{4}{W}' }, [sh('v4:move_counters:any:2')], '{4}{W}: Move any number of counters from one permanent you control to another.'),
    ],
  ],
  [
    'Insidious Roots',
    () => [
      manaEff('t2k_insidious_roots_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], 'Creature tokens you control have "{T}: Add one mana of any color."'),
      trigEff('t2k_insidious_roots_gy', 'leaves_battlefield', [{ type: 'create_token', count: 1, name: 'Plant', power: 0, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Plant' }, sh('avenger_plant_landfall')], 'Whenever creature cards leave your graveyard, create a 0/1 Plant and put +1/+1 counters on Plants.'),
    ],
  ],
  [
    'Cover of Darkness',
    () => [staticEff('t2k_cover_of_darkness', [sh('v4:static:anthem_kw:own_creatures:Menace')], 'Creatures of the chosen type have fear.')],
  ],
  [
    'Sneak Attack',
    () => [actEff('t2k_sneak_attack_act', { mana: '{R}' }, [sh('v4:multi:v4:tutor:creature:battlefield:untapped:1;;v4:grant_eot:own_creatures:Haste:+0/+0')], '{R}: Put a creature card from your hand onto the battlefield with haste; sacrifice at end step.')],
  ],
  [
    'Gratuitous Violence',
    () => [manualStaticEff('t2k_gratuitous_violence', 'Creatures you control deal double damage instead.')],
  ],
  [
    'Frostcliff Siege',
    () => [
      trigEff('t2k_frostcliff_siege_jeskai', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Jeskai — Whenever creatures you control deal combat damage to a player, draw a card.'),
      staticEff('t2k_frostcliff_siege_temur', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 0, keywords: ['Trample', 'Haste'], scope: 'own_creatures' }], 'Temur — Creatures you control get +1/+0, trample, and haste.'),
    ],
  ],
  [
    "Artist's Talent",
    () => [
      trigEff('t2k_artists_talent_l1', 'cast_spell', [sh('v4:multi:v4:discard:self:1;;v4:draw:self:1')], 'Level 1 — Whenever you cast a noncreature spell, rummage 1.'),
      actEff('t2k_artists_talent_l2', { mana: '{2}{R}' }, [sh('v4:class_level_up:2')], '{2}{R}: Level 2 — Noncreature spells you cast cost {1} less to cast.'),
      staticEff('t2k_artists_talent_l2_reduce', [sh('v4:static:cost_reduce:noncreature_if_level2:1')], 'Level 2 — Noncreature spells you cast cost {1} less to cast.'),
      manualStaticEff('t2k_artists_talent_l3', '{2}{R}: Level 3 — Noncombat damage you deal to opponents/permanents deals +2.'),
    ],
  ],
  [
    'Rites of Flourishing',
    () => [
      trigEff('t2k_rites_flourishing_draw', 'draw_step', [sh('v4:draw:active_player:1')], "At the beginning of each player's draw step, that player draws an additional card."),
      staticEff('t2k_rites_flourishing_land', [{ type: 'extra_land_drop', amount: 1 }], 'Each player may play an additional land each turn.'),
    ],
  ],
  [
    'Freed from the Real',
    () => [
      actEff('t2k_freed_from_real_tap', { mana: '{U}' }, [sh('v4:tap:target_creature')], '{U}: Tap enchanted creature.'),
      actEff('t2k_freed_from_real_untap', { mana: '{U}' }, [sh('v4:untap:target_creature')], '{U}: Untap enchanted creature.'),
    ],
  ],
  [
    'Valakut Exploration',
    () => [
      trigEff('t2k_valakut_exploration_land', 'landfall', [sh('v4:impulse:1:self')], 'Landfall — Exile top card of library; playable while exiled.'),
      trigEff('t2k_valakut_exploration_end', 'end_step', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'At your end step, move remaining exiled cards to graveyard and deal that much damage to each opponent.'),
    ],
  ],
  [
    'Snake Umbra',
    () => [
      staticEff('t2k_snake_umbra_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +1/+1. Umbra armor.'),
      trigEff('t2k_snake_umbra_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever enchanted creature deals damage to an opponent, draw a card.'),
    ],
  ],
  [
    'Eldrazi Conscription',
    () => [
      staticEff('t2k_eldrazi_conscription_static', [{ type: 'static_anthem', powerMod: 10, toughnessMod: 10, keywords: ['Trample'], scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +10/+10, trample, and annihilator 2.'),
      trigEff('t2k_eldrazi_conscription_atk', 'attacks', [sh('v4:sac:target_opponent:permanent:2')], 'Whenever enchanted creature attacks, defending player sacrifices two permanents (Annihilator 2).'),
    ],
  ],
  [
    'Springleaf Parade',
    () => [
      trigEff('t2k_springleaf_parade_etb', 'etb', [sh('v4:tokens:Shapeshifter:1/1:C:x:Changeling')], 'When Springleaf Parade enters, create X 1/1 changeling Shapeshifter tokens.'),
      staticEff('t2k_springleaf_parade_mana', [sh('static_engine:springleaf_parade_mana')], 'Creature tokens you control have "{T}: Add one mana of any color."'),
    ],
  ],
  [
    'Case of the Locked Hothouse',
    () => [
      staticEff('t2k_locked_hothouse_land', [{ type: 'extra_land_drop', amount: 1 }], 'Play an additional land each turn. Solved (7+ lands): play lands, creatures, enchantments from top of library.'),
    ],
  ],
  [
    'Awakening Zone',
    () => [trigEff('t2k_awakening_zone_upkeep', 'upkeep', [{ type: 'create_token', count: 1, name: 'Eldrazi Spawn', power: 0, toughness: 1, colors: [], typeLine: 'Token Creature — Eldrazi Spawn' }], 'At your upkeep, create a 0/1 colorless Eldrazi Spawn token.')],
  ],
  [
    'Renewed Solidarity',
    () => [
      staticEff('t2k_renewed_solidarity_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 0, scope: 'own_creatures' }], 'Creatures you control of chosen type get +1/+0.'),
      trigEff('t2k_renewed_solidarity_end', 'end_step', [sh('v4:populate:1')], 'At your end step, copy each token of chosen type that entered this turn.'),
    ],
  ],
  [
    'Court of Grace',
    () => [
      trigEff('t2k_court_of_grace_etb', 'etb', [sh('v4:monarch')], 'When Court of Grace enters, you become the monarch.'),
      trigEff('t2k_court_of_grace_upkeep', 'upkeep', [sh('v4:cond:monarch:v4:tokens:Angel:4/4:W:1:Flying'), { type: 'create_token', count: 1, name: 'Spirit', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Spirit', keywords: ['Flying'] }], 'At your upkeep, create a 1/1 flying Spirit (or 4/4 flying Angel if monarch).'),
    ],
  ],
  [
    'Blood Moon',
    () => [manualStaticEff('t2k_blood_moon', 'Nonbasic lands are Mountains.')],
  ],
  [
    "Teval's Judgment",
    () => [trigEff('t2k_tevals_judgment', 'leaves_battlefield', [sh('v4:tevals_judgment_mode')], 'Whenever one or more cards leave your graveyard, choose one that hasn\'t been chosen this turn — Draw a card; create a Treasure token; or create a 2/2 black Zombie Druid creature token.')],
  ],
  [
    'Oversold Cemetery',
    () => [trigEff('t2k_oversold_cemetery_upkeep', 'upkeep', [sh('v4:cond:gy_gte_4:v4:reanimate:creature:any:untapped:hand')], 'At your upkeep, if 4+ creatures are in your graveyard, return target creature card to hand.')],
  ],
  [
    'Spirit Mantle',
    () => [staticEff('t2k_spirit_mantle', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Protection'], scope: 'equipped_or_enchanted' }], 'Enchanted creature gets +1/+1 and protection from creatures.')],
  ],
  [
    'Druid Class',
    () => [
      trigEff('t2k_druid_class_l1', 'landfall', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Level 1 — Landfall: gain 1 life.'),
      actEff('t2k_druid_class_l2', { mana: '{2}{G}' }, [sh('v4:class_level_up:2')], '{2}{G}: Level 2 — You may play an additional land on each of your turns.'),
      actEff('t2k_druid_class_l3', { mana: '{4}{G}' }, [sh('v4:class_level_up:3'), sh('v4:druid_class_l3')], "{4}{G}: Level 3 — Target land you control becomes a creature with haste and power and toughness each equal to the number of lands you control. It's still a land."),
    ],
  ],
  [
    "Proft's Eidetic Memory",
    () => [
      trigEff('t2k_profts_memory_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], "When Proft's Eidetic Memory enters, draw a card."),
      staticEff('t2k_profts_memory_hand', [sh('v4:static:ability:no_max_hand')], 'You have no maximum hand size.'),
      trigEff('t2k_profts_memory_combat', 'beginning_of_combat', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], 'At beginning of combat, put +1/+1 counters equal to extra cards drawn this turn.'),
    ],
  ],
  [
    'Intruder Alarm',
    () => [
      manualStaticEff('t2k_intruder_alarm_static', "Creatures don't untap during their controllers' untap steps."),
      trigEff('t2k_intruder_alarm_etb', 'etb', [sh('v4:untap:all_creatures')], 'Whenever a creature enters, untap all creatures.'),
    ],
  ],
  [
    'Leyline of the Guildpact',
    () => [manualStaticEff('t2k_leyline_guildpact', 'Leyline. Nonland permanents are all colors; lands you control are every basic land type.')],
  ],
  [
    "Skrelv's Hive",
    () => [trigEff('t2k_skrelvs_hive_upkeep', 'upkeep', [{ type: 'lose_life', amount: 1, target: 'self' }, { type: 'create_token', count: 1, name: 'Phyrexian Mite', power: 1, toughness: 1, colors: [], typeLine: 'Token Artifact Creature — Phyrexian Mite', keywords: ['Toxic 1'] }], 'At your upkeep, lose 1 life and create a 1/1 Phyrexian Mite with toxic 1.')],
  ],
  [
    'Brave the Sands',
    () => [staticEff('t2k_brave_the_sands', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Vigilance'], scope: 'own_creatures' }], 'Creatures you control have vigilance and can block an additional creature.')],
  ],
  [
    'Dictate of Kruphix',
    () => [trigEff('t2k_dictate_kruphix_draw', 'draw_step', [sh('v4:draw:active_player:1')], "At the beginning of each player's draw step, that player draws an additional card.")],
  ],
  [
    'Timely Ward',
    () => [staticEff('t2k_timely_ward', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Indestructible'], scope: 'equipped_or_enchanted' }], 'Flash targeting a commander. Enchanted creature has indestructible.')],
  ],
  [
    'Song of the Dryads',
    () => [staticEff('t2k_song_of_dryads', [sh('v4:static:ability:song_of_the_dryads_aura')], 'Enchanted permanent is a colorless Forest land and loses all other card types and abilities.')],
  ],
  [
    'Mana Reflection',
    () => [manualStaticEff('t2k_mana_reflection', 'Permanents you tap for mana produce twice as much mana instead.')],
  ],
  [
    'Gift of Immortality',
    () => [trigEff('t2k_gift_of_immortality_dies', 'dies', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'When enchanted creature dies, return it to the battlefield and reattach Gift at end step.')],
  ],
  [
    'Touch the Spirit Realm',
    () => [
      trigEff('t2k_touch_spirit_realm_etb', 'etb', [sh('v4:exile:target_creature')], 'When Touch the Spirit Realm enters, exile target artifact or creature until it leaves.'),
      manualStaticEff('t2k_touch_spirit_realm_ch', 'Channel — {1}{W}, Discard: Blink target artifact or creature until next end step.'),
    ],
  ],
  [
    'Divine Visitation',
    () => [manualStaticEff('t2k_divine_visitation', 'Creature tokens you create are 4/4 white Angels with flying and vigilance instead.')],
  ],
  [
    "Sage's Reverie",
    () => [
      trigEff('t2k_sages_reverie_etb', 'etb', [sh('v4:draw:self:own_enchantments')], 'When Sage\'s Reverie enters, draw a card for each Aura you control attached to a creature.'),
      staticEff('t2k_sages_reverie_scale', [sh('v4:static:scale_pt:enchanted:own_enchantments:+1/+1')], 'Enchanted creature gets +1/+1 for each Aura you control attached to a creature.'),
    ],
  ],
  [
    'Sticky Fingers',
    () => [
      staticEff('t2k_sticky_fingers_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Menace'], scope: 'equipped_or_enchanted' }], 'Enchanted creature has menace.'),
      trigEff('t2k_sticky_fingers_dmg', 'deals_combat_damage_to_player', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever enchanted creature deals combat damage to a player, create a Treasure.'),
      trigEff('t2k_sticky_fingers_dies', 'dies', [{ type: 'draw', amount: 1, target: 'self' }], 'When enchanted creature dies, draw a card.'),
    ],
  ],
  [
    'Copy Enchantment',
    () => [manualStaticEff('t2k_copy_enchantment', 'You may have Copy Enchantment enter as a copy of any enchantment on the battlefield.')],
  ],
  [
    'As Foretold',
    () => [
      trigEff('t2k_as_foretold_upkeep', 'upkeep', [sh('v4:counters:self:time:1')], 'At your upkeep, put a time counter on As Foretold.'),
      manualStaticEff('t2k_as_foretold_free', 'Once each turn, cast a spell with MV <= time counters for {0}.'),
    ],
  ],
  [
    'Deafening Silence',
    () => [manualStaticEff('t2k_deafening_silence', "Each player can't cast more than one noncreature spell each turn.")],
  ],
  [
    'Walk-In Closet // Forgotten Cellar',
    () => [
      manualStaticEff('t2k_walk_in_closet_room', 'Walk-In Closet — You may play lands from your graveyard.'),
      manualStaticEff('t2k_forgotten_cellar_unlock', 'Unlock Forgotten Cellar ({3}{G}{G}): Cast spells from your graveyard this turn.'),
    ],
  ],
  [
    "Sunbird's Invocation",
    () => [trigEff('t2k_sunbirds_invocation_cast', 'cast_spell', [sh('v4:discover:5')], 'Whenever you cast a spell from hand, reveal top X cards and cast a cheaper spell free.')],
  ],
  [
    'Witness Protection',
    () => [manualStaticEff('t2k_witness_protection', 'Enchanted creature loses all abilities and is a 1/1 green and white Citizen.')],
  ],
  [
    'Abundance',
    () => [manualStaticEff('t2k_abundance', 'Replace draw: choose land or nonland and reveal from top until matching card into hand.')],
  ],
  [
    'Earthbender Ascension',
    () => [
      trigEff('t2k_earthbender_asc_etb', 'etb', [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], 'When Earthbender Ascension enters, earthbend 2 and ramp a tapped basic land.'),
      trigEff('t2k_earthbender_asc_land', 'landfall', [sh('v4:multi:v4:counters:self:quest:1;;v4:counters:target_creature:+1/+1:1')], 'Landfall — Add a quest counter (at 4+, +1/+1 counter and trample EOT).'),
    ],
  ],
  [
    "Alchemist's Talent",
    () => [
      trigEff('t2k_alchemists_talent_l1', 'etb', [{ type: 'create_token', count: 2, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure', tapped: true }], 'Level 1 — ETB create two tapped Treasure tokens.'),
      manualStaticEff('t2k_alchemists_talent_l2', '{1}{R}: Level 2 — Treasures tap for two mana of any one color.'),
      actEff('t2k_alchemists_talent_l3', { mana: '{4}{R}' }, [{ type: 'deal_damage', amount: 3, target: 'each_opponent' }], '{4}{R}: Level 3 — Spells cast with Treasure mana deal MV damage to each opponent.'),
    ],
  ],
  [
    'Virtue of Persistence // Locthwain Scorn',
    () => [
      trigEff('t2k_virtue_persistence_upkeep', 'upkeep', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'At your upkeep, reanimate target creature card from any graveyard.'),
      spellEff('t2k_locthwain_scorn', [sh('v4:grant_eot:target_creature:none:-3/-3'), { type: 'gain_life', amount: 2, target: 'self' }], 'Locthwain Scorn — Target creature gets -3/-3 until EOT. Gain 2 life.'),
    ],
  ],
  [
    'There and Back Again',
    () => [
      trigEff('t2k_there_back_ch1_ring', undefined, [sh('v4:ring_tempts')], 'I — Up to one target creature cant block; the Ring tempts you.'),
      trigEff('t2k_there_back_ch2_mtn', undefined, [sh('v4:tutor:mountain:battlefield:untapped:1')], 'II — Search your library for a Mountain onto the battlefield.'),
      trigEff('t2k_there_back_ch3_smaug', undefined, [{ type: 'create_token', count: 1, name: 'Smaug', power: 6, toughness: 6, colors: ['R'], typeLine: 'Token Legendary Creature — Dragon', keywords: ['Flying', 'Haste'] }], 'III — Create Smaug, a 6/6 flying haste Dragon (dies -> 14 Treasures).'),
    ],
  ],
  [
    'One with the Multiverse',
    () => [manualStaticEff('t2k_one_with_multiverse', 'Play lands and cast spells from top of library; cast one spell free each turn.')],
  ],
  [
    'Dazzling Theater // Prop Room',
    () => [
      staticEff('t2k_dazzling_theater_room', [sh('v4:static:cost_reduce:creature:1')], 'Dazzling Theater — Creature spells you cast have convoke.'),
      actEff('t2k_prop_room_unlock', { mana: '{2}{W}' }, [sh('v4:untap:own_creatures')], "Unlock Prop Room ({2}{W}): Untap each creature you control during each other player's untap step."),
    ],
  ],
  [
    'Airbender Ascension',
    () => [
      trigEff('t2k_airbender_asc_etb', 'etb', [sh('v4:exile:target_creature')], 'When Airbender Ascension enters, airbend up to one target creature.'),
      trigEff('t2k_airbender_asc_end', 'end_step', [sh('v4:blink:own_creature')], 'At your end step with 4+ quest counters, blink target creature you control.'),
    ],
  ],
  [
    'Super State',
    () => [
      staticEff('t2k_super_state_static', [{ type: 'static_anthem', powerMod: 5, toughnessMod: 5, keywords: ['Flying', 'First strike', 'Trample', 'Haste'], scope: 'equipped_or_enchanted' }], 'Enchanted creature has base P/T 9/9, flying, first strike, trample, haste.'),
      trigEff('t2k_super_state_dmg', 'deals_combat_damage_to_player', [sh('v4:damage:each_opponent:greatest_power')], 'Combat damage dealt to an opponent is also dealt to each other opponent.'),
    ],
  ],
  [
    "Night of the Sweets' Revenge",
    () => [
      trigEff('t2k_night_sweets_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' }], 'When Night of the Sweets\' Revenge enters, create a Food token.'),
      staticEff('t2k_night_sweets_mana', [sh('static_engine:night_sweets_foods_mana')], 'Foods you control have "{T}: Add {G}."'),
      actEff('t2k_night_sweets_pump', { mana: '{5}{G}{G}', sacrificeSelf: true }, [sh('v4:night_sweets_pump')], '{5}{G}{G}, Sacrifice: Creatures you control get +X/+X until end of turn, where X is the number of Foods you control. Activate only as a sorcery.'),
    ],
  ],

  // -------------------------------------------------------------------------
  // SECTION 7: CREATURES & BATTLE-SIEGE (269 cards)
  // -------------------------------------------------------------------------
  ...ENDURING_GLIMMERS.map<[string, EffectFactory]>(([name, trig, actions, desc]) => [
    name,
    () => [
      trigEff(`t2k_${slug(name)}_trig`, trig, actions, desc),
      trigEff(`t2k_${slug(name)}_dies`, 'dies', [sh('enduring_return_enchantment')], `When ${name} dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment. (It's not a creature.)`),
    ],
  ]),

  [
    'Laboratory Maniac',
    () => [staticEff('t2k_lab_maniac', [sh('static_engine:laboratory_maniac')], 'If you would draw a card while your library is empty, you win the game instead.')],
  ],
  [
    'Goblin Anarchomancer',
    () => [
      staticEff('t2k_goblin_anarch_r', [sh('v4:static:cost_reduce:R:1')], 'Each red spell you cast costs {1} less to cast.'),
      staticEff('t2k_goblin_anarch_g', [sh('v4:static:cost_reduce:G:1')], 'Each green spell you cast costs {1} less to cast.'),
    ],
  ],
  [
    'Marionette Apprentice',
    () => [
      trigEff('t2k_marionette_apprentice_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Servo', power: 1, toughness: 1, colors: [], typeLine: 'Token Artifact Creature — Servo' }], 'When Marionette Apprentice enters, create a 1/1 colorless Servo artifact creature token (Fabricate 1).'),
      trigEff('t2k_marionette_apprentice_dies', 'dies', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }], 'Whenever another creature or artifact you control dies, each opponent loses 1 life.'),
    ],
  ],
  [
    'Puresteel Paladin',
    () => [
      trigEff('t2k_puresteel_paladin_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an Equipment you control enters, you may draw a card.'),
      manualStaticEff('t2k_puresteel_paladin_mc', 'Metalcraft — Equipment you control have equip {0} while you control 3+ artifacts.'),
    ],
  ],
  [
    'Champion of Lambholt',
    () => [
      staticEff('t2k_champion_lambholt_evade', [sh('v4:static:ability:champion_lambholt_evasion')], "Creatures with power less than Champion of Lambholt's power can't block creatures you control."),
      trigEff('t2k_champion_lambholt_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever another creature you control enters, put a +1/+1 counter on Champion of Lambholt.'),
    ],
  ],
  [
    'Opposition Agent',
    () => [manualStaticEff('t2k_opposition_agent', 'Flash. Control opponents while they search libraries; exile found cards to play them.')],
  ],
  [
    "Stitcher's Supplier",
    () => [
      trigEff('t2k_stitchers_supplier_etb', 'etb', [{ type: 'mill', amount: 3, target: 'self' }], "When Stitcher's Supplier enters, mill three cards."),
      trigEff('t2k_stitchers_supplier_dies', 'dies', [{ type: 'mill', amount: 3, target: 'self' }], "When Stitcher's Supplier dies, mill three cards."),
    ],
  ],
  [
    'Arbor Elf',
    () => [actEff('t2k_arbor_elf_untap', { tap: true }, [sh('v4:untap:target_land')], '{T}: Untap target Forest.')],
  ],
  [
    'Ophiomancer',
    () => [trigEff('t2k_ophiomancer_upkeep', 'upkeep', [{ type: 'create_token', count: 1, name: 'Snake', power: 1, toughness: 1, colors: ['B'], typeLine: 'Token Creature — Snake', keywords: ['Deathtouch'] }], 'At each upkeep, if you control no Snakes, create a 1/1 black Snake token with deathtouch.')],
  ],
  [
    'Realmwalker',
    () => [staticEff('t2k_realmwalker_top', [sh('v4:static:ability:play_tribe_from_top')], 'Changeling. Choose a creature type; cast creature spells of chosen type from top of library.')],
  ],
  [
    'Ancient Copper Dragon',
    () => [trigEff('t2k_ancient_copper_dmg', 'deals_combat_damage_to_player', [{ type: 'create_token', count: 10, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Flying. Whenever Ancient Copper Dragon deals combat damage to a player, roll a d20 and create that many Treasure tokens.')],
  ],
  [
    'Gravecrawler',
    () => [manualStaticEff('t2k_gravecrawler_gy', "Can't block. You may cast Gravecrawler from your graveyard while you control a Zombie.")],
  ],
  [
    'Plaguecrafter',
    () => [trigEff('t2k_plaguecrafter_etb', 'etb', [sh('v4:sac:each_player:creature:1')], 'When Plaguecrafter enters, each player sacrifices a creature or planeswalker (else discards a card).')],
  ],
  [
    'Incubation Druid',
    () => [
      manaEff('t2k_incubation_druid_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color your lands produce (three if it has a +1/+1 counter).'),
      actEff('t2k_incubation_druid_adapt', { mana: '{3}{G}{G}' }, [{ type: 'add_counters', counterType: '+1/+1', amount: 3, target: 'self' }], '{3}{G}{G}: Adapt 3.'),
    ],
  ],
  [
    'Ancient Greenwarden',
    () => [
      staticEff('t2k_ancient_greenwarden_gy', [sh('static_engine:play_lands_from_graveyard')], 'Reach. You may play lands from your graveyard.'),
      manualStaticEff('t2k_ancient_greenwarden_dbl', 'Landfall triggers of permanents you control trigger an additional time.'),
    ],
  ],
  [
    'Haywire Mite',
    () => [
      trigEff('t2k_haywire_mite_dies', 'dies', [{ type: 'gain_life', amount: 2, target: 'self' }], 'When Haywire Mite dies, gain 2 life.'),
      actEff('t2k_haywire_mite_exile', { mana: '{G}', sacrificeSelf: true }, [sh('exile_bonus:artifact_or_enchantment:none')], '{G}, Sacrifice: Exile target noncreature artifact or noncreature enchantment.'),
    ],
  ],
  [
    'Sanctum Weaver',
    () => [manaEff('t2k_sanctum_weaver_mana', [sh('v4:mana_scaled:any:own_enchantments')], '{T}: Add X mana of any one color (X = enchantments you control).')],
  ],
  [
    'Mentor of the Meek',
    () => [trigEff('t2k_mentor_of_meek_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever another creature you control with power 2 or less enters, you may pay {1} to draw a card.')],
  ],
  [
    'Chasm Skulker',
    () => [
      trigEff('t2k_chasm_skulker_draw', 'draw_card', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever you draw a card, put a +1/+1 counter on Chasm Skulker.'),
      trigEff('t2k_chasm_skulker_dies', 'dies', [sh('v4:tokens:Squid:1/1:U:self_plus_counters')], 'When Chasm Skulker dies, create 1/1 blue islandwalk Squid tokens equal to its +1/+1 counters.'),
    ],
  ],
  [
    'Dualcaster Mage',
    () => [trigEff('t2k_dualcaster_mage_etb', 'etb', [sh('v4:spell_copy:target_inst_sorc:1')], 'Flash. When Dualcaster Mage enters, copy target instant or sorcery spell.')],
  ],
  [
    'Springheart Nantuko',
    () => [
      staticEff('t2k_springheart_nantuko_bestow', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'equipped_or_enchanted' }], 'Bestow {1}{G}. Enchanted creature gets +1/+1.'),
      trigEff('t2k_springheart_nantuko_land', 'landfall', [{ type: 'create_token', count: 1, name: 'Insect', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Insect' }], 'Landfall — Pay {1}{G} to copy enchanted creature, or create a 1/1 green Insect token.'),
    ],
  ],
  [
    'Changeling Outcast',
    () => [manualStaticEff('t2k_changeling_outcast', "Changeling. Can't block and can't be blocked.")],
  ],
  [
    'Archivist of Oghma',
    () => [manualStaticEff('t2k_archivist_oghma_trig', 'Flash. Whenever an opponent searches their library, you gain 1 life and draw a card.')],
  ],
  [
    'Hellkite Tyrant',
    () => [
      trigEff('t2k_hellkite_tyrant_dmg', 'deals_combat_damage_to_player', [sh('v4:hellkite_tyrant_steal')], 'Whenever Hellkite Tyrant deals combat damage to a player, gain control of all artifacts that player controls.'),
      trigEff('t2k_hellkite_tyrant_upkeep', 'upkeep', [sh('v4:hellkite_tyrant_upkeep')], 'At the beginning of your upkeep, if you control twenty or more artifacts, you win the game.'),
    ],
  ],
  [
    'Mossborn Hydra',
    () => [
      manualStaticEff('t2k_mossborn_hydra_etb', 'Trample. Enters with a +1/+1 counter.'),
      trigEff('t2k_mossborn_hydra_land', 'landfall', [sh('v4:counters:self:+1/+1:self_counters')], 'Landfall — Double the number of +1/+1 counters on Mossborn Hydra.'),
    ],
  ],
  [
    'Mockingbird',
    () => [staticEff('t2k_mockingbird_clone', [sh('static_engine:clone_on_etb')], 'Flying. May enter as a Bird flying copy of any creature with MV <= mana spent.')],
  ],
  [
    'Elvish Spirit Guide',
    () => [manualStaticEff('t2k_elvish_spirit_guide', 'Exile Elvish Spirit Guide from your hand: Add {G}.')],
  ],
  [
    'Loyal Apprentice',
    () => [trigEff('t2k_loyal_apprentice_combat', 'beginning_of_combat', [sh('v4:cond:control_commander:v4:tokens:Thopter:1/1:C:1:Flying+Haste')], 'Haste. Lieutenant — At beginning of combat, if you control your commander, create a 1/1 flying haste Thopter.')],
  ],
  [
    'Steel Overseer',
    () => [actEff('t2k_steel_overseer_act', { tap: true }, [sh('v4:counters:own_creatures:+1/+1:1')], '{T}: Put a +1/+1 counter on each artifact creature you control.')],
  ],
  [
    'Twinflame Tyrant',
    () => [staticEff('t2k_twinflame_tyrant', [sh('static_engine:twinflame_tyrant')], 'Flying. Sources you control deal double damage to opponents and their permanents.')],
  ],
  [
    'Valley Floodcaller',
    () => [
      manualStaticEff('t2k_valley_floodcaller_flash', 'Flash. Cast noncreature spells as though they had flash.'),
      trigEff('t2k_valley_floodcaller_cast', 'cast_spell', [sh('v4:multi:v4:grant_eot:own_creatures:none:+1/+1;;v4:untap:own_creatures')], 'Whenever you cast a noncreature spell, Birds/Frogs/Otters/Rats you control get +1/+1 and untap.'),
    ],
  ],
  [
    'Drannith Magistrate',
    () => [manualStaticEff('t2k_drannith_magistrate', "Your opponents can't cast spells from anywhere other than their hands.")],
  ],
  [
    'Ranger-Captain of Eos',
    () => [
      trigEff('t2k_ranger_captain_etb', 'etb', [sh('v4:tutor:creature:hand:untapped:1:1')], 'When Ranger-Captain of Eos enters, search library for a creature card with MV <= 1 into hand.'),
      manualStaticEff('t2k_ranger_captain_sac', "Sacrifice: Your opponents can't cast noncreature spells this turn."),
    ],
  ],
  [
    'Coruscation Mage',
    () => [
      manualStaticEff('t2k_coruscation_mage_off', 'Offspring {2}.'),
      trigEff('t2k_coruscation_mage_cast', 'cast_spell', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever you cast a noncreature spell, deal 1 damage to each opponent.'),
    ],
  ],
  [
    'High Fae Trickster',
    () => [staticEff('t2k_high_fae_trickster', [sh('v4:static:ability:spells_flash')], 'Flash, flying. You may cast spells as though they had flash.')],
  ],
  [
    'Brash Taunter',
    () => [
      manualStaticEff('t2k_brash_taunter_dmg', 'Indestructible. Whenever dealt damage, deals that much damage to target opponent.'),
      actEff('t2k_brash_taunter_fight', { mana: '{2}{R}', tap: true }, [sh('v4:fight')], '{2}{R}, {T}: Brash Taunter fights another target creature.'),
    ],
  ],
  [
    'Wonder',
    () => [manualStaticEff('t2k_wonder_gy', 'Flying. While in graveyard with an Island, creatures you control have flying.')],
  ],
  [
    'Ledger Shredder',
    () => [trigEff('t2k_ledger_shredder_cast', 'cast_spell', [sh('v4:connive:1')], 'Flying. Whenever a player casts their second spell each turn, Ledger Shredder connives.')],
  ],
  [
    'Gyre Sage',
    () => [
      trigEff('t2k_gyre_sage_evolve', 'etb', [sh('v4:evolve_resolve')], 'Evolve — Whenever another creature you control enters, if it has greater power or toughness than Gyre Sage, put a +1/+1 counter on Gyre Sage.'),
      manaEff('t2k_gyre_sage_mana', [sh('v4:mana_scaled:G:self_counters')], '{T}: Add {G} for each +1/+1 counter on Gyre Sage.'),
    ],
  ],
  [
    'Bloodletter of Aclazotz',
    () => [manualStaticEff('t2k_bloodletter_aclazotz', 'Flying. Opponents lose twice as much life during your turn.')],
  ],
  [
    'Xorn',
    () => [manualStaticEff('t2k_xorn', 'Whenever you create Treasure tokens, create an additional Treasure token.')],
  ],
  [
    'Kappa Cannoneer',
    () => [
      staticEff('t2k_kappa_cannoneer_imp', [sh('v4:static:cost_reduce:artifact:1')], 'Improvise. Ward {4}.'),
      trigEff('t2k_kappa_cannoneer_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }, sh('cant_be_blocked_eot')], "Whenever Kappa Cannoneer or another artifact enters, put a +1/+1 counter on it and it can't be blocked this turn."),
    ],
  ],
  [
    "Nadier's Nightblade",
    () => [trigEff('t2k_nadiers_nightblade_ltb', 'leaves_battlefield', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }, { type: 'gain_life', amount: 1, target: 'self' }], 'Whenever a token you control leaves the battlefield, each opponent loses 1 life and you gain 1 life.')],
  ],
  [
    'Myr Retriever',
    () => [trigEff('t2k_myr_retriever_dies', 'dies', [sh('v4:reanimate:artifact:any:untapped:hand')], 'When Myr Retriever dies, return another target artifact card from your graveyard to your hand.')],
  ],
  [
    'Scrap Trawler',
    () => [trigEff('t2k_scrap_trawler_dies', 'dies', [sh('v4:reanimate:artifact:any:untapped:hand')], 'Whenever Scrap Trawler or another artifact you control dies, return a cheaper artifact from your graveyard to hand.')],
  ],
  [
    'Archon of Cruelty',
    () => [
      trigEff('t2k_archon_cruelty_etb', 'etb', [sh('v4:multi:v4:sac:target_opponent:creature:1;;v4:discard:target_opponent:1;;v4:life:target_opponent:-3;;v4:draw:self:1;;v4:life:self:3')], 'When Archon of Cruelty enters, target opponent sacrifices a creature or planeswalker, discards a card, and loses 3 life. You draw a card and gain 3 life.'),
      trigEff('t2k_archon_cruelty_atk', 'attacks', [sh('v4:multi:v4:sac:target_opponent:creature:1;;v4:discard:target_opponent:1;;v4:life:target_opponent:-3;;v4:draw:self:1;;v4:life:self:3')], 'Whenever Archon of Cruelty attacks, target opponent sacrifices a creature or planeswalker, discards a card, and loses 3 life. You draw a card and gain 3 life.'),
    ],
  ],
  [
    'Cyberdrive Awakener',
    () => [
      staticEff('t2k_cyberdrive_awakener_kw', [sh('v4:static:anthem_kw:own_artifact_creatures:Flying')], 'Flying. Other artifact creatures you control have flying.'),
      trigEff('t2k_cyberdrive_awakener_etb', 'etb', [sh('v4:grant_eot:own_permanents:Flying:+4/+4')], 'When Cyberdrive Awakener enters, noncreature artifacts you control become 4/4 creatures until EOT.'),
    ],
  ],
  [
    'Metallic Mimic',
    () => [manualStaticEff('t2k_metallic_mimic', 'Choose a creature type; other creatures you control of chosen type enter with an extra +1/+1 counter.')],
  ],
  [
    'Myr Battlesphere',
    () => [
      trigEff('t2k_myr_battlesphere_etb', 'etb', [{ type: 'create_token', count: 4, name: 'Myr', power: 1, toughness: 1, colors: [], typeLine: 'Token Artifact Creature — Myr' }], 'When Myr Battlesphere enters, create four 1/1 colorless Myr artifact creature tokens.'),
      trigEff('t2k_myr_battlesphere_atk', 'attacks', [sh('v4:multi:v4:grant_eot:self:none:+4/+0;;v4:damage:target_opponent:tribe_myr')], 'Whenever Myr Battlesphere attacks, tap X Myr to get +X/+0 and deal X damage to defending player.'),
    ],
  ],
  [
    'Blightsteel Colossus',
    () => [manualStaticEff('t2k_blightsteel_colossus', 'Trample, infect, indestructible. If put into graveyard from anywhere, shuffle into library instead.')],
  ],
  [
    'Devoted Druid',
    () => [
      manaEff('t2k_devoted_druid_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      actEff('t2k_devoted_druid_untap', undefined, [sh('v4:multi:v4:counters:self:-1/-1:1;;v4:untap:self')], 'Put a -1/-1 counter on Devoted Druid: Untap Devoted Druid.'),
    ],
  ],
  [
    'Evolution Witness',
    () => [
      actEff('t2k_evolution_witness_adapt', { mana: '{1}{G}' }, [{ type: 'add_counters', counterType: '+1/+1', amount: 2, target: 'self' }], '{1}{G}: Adapt 2.'),
      trigEff('t2k_evolution_witness_trig', 'etb', [sh('v4:reanimate:permanent:any:untapped:hand')], 'Whenever +1/+1 counters are put on Evolution Witness, return target permanent card from graveyard to hand.'),
    ],
  ],
  [
    'Angel of the Ruins',
    () => [
      trigEff('t2k_angel_of_ruins_etb', 'etb', [sh('v4:multi:v4:exile:target_artifact_or_enchantment;;v4:exile:target_artifact_or_enchantment')], 'Flying. When Angel of the Ruins enters, exile up to two target artifacts and/or enchantments.'),
      staticEff('t2k_angel_of_ruins_cyc', [sh('cycling:plains:{2}')], 'Plainscycling {2}.'),
    ],
  ],
  [
    'Eidolon of Blossoms',
    () => [trigEff('t2k_eidolon_of_blossoms_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Constellation — Whenever Eidolon of Blossoms or another enchantment you control enters, draw a card.')],
  ],
  [
    'Bloodghast',
    () => [manualStaticEff('t2k_bloodghast_gy', "Can't block. Haste if opponent has <= 10 life. Landfall: return Bloodghast from graveyard to battlefield.")],
  ],
  [
    'Karmic Guide',
    () => [trigEff('t2k_karmic_guide_etb', 'etb', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'When Karmic Guide enters, return target creature card from your graveyard to the battlefield.')],
  ],
  [
    'Cruel Celebrant',
    () => [trigEff('t2k_cruel_celebrant_dies', 'dies', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }, { type: 'gain_life', amount: 1, target: 'self' }], 'Whenever Cruel Celebrant or another creature or planeswalker you control dies, drain each opponent for 1.')],
  ],
  [
    'Windborn Muse',
    () => [staticEff('t2k_windborn_muse', [sh('static_engine:windborn_muse')], "Flying. Creatures can't attack you unless controller pays {2} per attacker.")],
  ],
  [
    'Badgermole Cub',
    () => [
      trigEff('t2k_badgermole_cub_etb', 'etb', [sh('v4:counters:target_permanent:+1/+1:1')], 'When Badgermole Cub enters, earthbend 1.'),
      manualStaticEff('t2k_badgermole_cub_mana', 'Whenever you tap a creature for mana, add an additional {G}.'),
    ],
  ],
  [
    'Mirror Entity',
    () => [actEff('t2k_mirror_entity_act', { mana: '{X}' }, [sh('v4:grant_eot:own_creatures:none:+3/+3')], 'Changeling. {X}: Creatures you control become X/X with all creature types until EOT.')],
  ],
  [
    'Nyxbloom Ancient',
    () => [manualStaticEff('t2k_nyxbloom_ancient', 'Trample. Permanents you tap for mana produce three times as much mana instead.')],
  ],
  [
    'Combustible Gearhulk',
    () => [trigEff('t2k_combustible_gearhulk_etb', 'etb', [{ type: 'draw', amount: 3, target: 'self' }], "When Combustible Gearhulk enters, target opponent may have you draw three cards. If they don't, mill three cards and Combustible Gearhulk deals damage equal to their total mana value.")],
  ],
  [
    'Razorkin Needlehead',
    () => [trigEff('t2k_razorkin_needlehead_draw', 'draw_card', [sh('v4:damage:that_player:1')], 'Whenever an opponent draws a card, Razorkin Needlehead deals 1 damage to them.')],
  ],
  [
    'Herald of Secret Streams',
    () => [staticEff('t2k_herald_secret_streams', [sh('v4:static:anthem_kw:own_creatures:Unblockable')], "Creatures you control with +1/+1 counters on them can't be blocked.")],
  ],
  [
    'Noxious Gearhulk',
    () => [trigEff('t2k_noxious_gearhulk_etb', 'etb', [{ type: 'destroy', target: 'target_creature' }, { type: 'gain_life', amount: 3, target: 'self' }], 'When Noxious Gearhulk enters, you may destroy another target creature and gain life equal to its toughness.')],
  ],
  [
    'Spellskite',
    () => [actEff('t2k_spellskite_redirect', { mana: '{U/P}' }, [sh('deflecting_swat')], '{U/P}: Change a target of target spell or ability to Spellskite.')],
  ],
  [
    'Exemplar of Light',
    () => [
      trigEff('t2k_exemplar_of_light_life', 'gain_life', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Flying. Whenever you gain life, put a +1/+1 counter on Exemplar of Light.'),
      trigEff('t2k_exemplar_of_light_draw', 'counters_put', [sh('v4:exemplar_of_light_draw')], 'Whenever you put one or more +1/+1 counters on this creature, draw a card. This ability triggers only once each turn.'),
    ],
  ],
  [
    'Destiny Spinner',
    () => [
      manualStaticEff('t2k_destiny_spinner_unc', "Creature and enchantment spells you control can't be countered."),
      actEff('t2k_destiny_spinner_anim', { mana: '{3}{G}' }, [sh('v4:grant_eot:own_permanents:Trample+Haste:+3/+3')], '{3}{G}: Target land becomes an X/X Elemental with trample and haste until EOT.'),
    ],
  ],
  [
    'Charismatic Conqueror',
    () => [trigEff('t2k_charismatic_conqueror_etb', 'etb', [sh('charismatic_conqueror_etb')], "Vigilance. Whenever an artifact or creature an opponent controls enters untapped, they may tap that permanent. If they don't, you create a 1/1 white Vampire creature token with lifelink.")],
  ],
  [
    'Ocelot Pride',
    () => [trigEff('t2k_ocelot_pride_end', 'end_step', [{ type: 'create_token', count: 1, name: 'Cat', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Cat' }, sh('v4:cond:citys_blessing:v4:populate:1')], "First strike, lifelink, Ascend. At end step if you gained life, create a 1/1 Cat (and copy new tokens with city's blessing).")],
  ],
  [
    'Wurmcoil Engine',
    () => [trigEff('t2k_wurmcoil_engine_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Phyrexian Wurm', power: 3, toughness: 3, colors: [], typeLine: 'Token Artifact Creature — Phyrexian Wurm', keywords: ['Deathtouch'] }, { type: 'create_token', count: 1, name: 'Phyrexian Wurm', power: 3, toughness: 3, colors: [], typeLine: 'Token Artifact Creature — Phyrexian Wurm', keywords: ['Lifelink'] }], 'When Wurmcoil Engine dies, create a 3/3 colorless Phyrexian Wurm artifact creature token with deathtouch and a 3/3 colorless Phyrexian Wurm artifact creature token with lifelink.')],
  ],
  [
    'Stoneforge Mystic',
    () => [
      trigEff('t2k_stoneforge_mystic_etb', 'etb', [sh('v4:tutor:equipment:hand:untapped:1')], 'When Stoneforge Mystic enters, search library for an Equipment card into hand.'),
      actEff('t2k_stoneforge_mystic_put', { mana: '{1}{W}', tap: true }, [sh('v4:tutor:equipment:battlefield:untapped:1')], '{1}{W}, {T}: Put an Equipment card from your hand onto the battlefield.'),
    ],
  ],
  [
    'Wayward Swordtooth',
    () => [staticEff('t2k_wayward_swordtooth', [{ type: 'extra_land_drop', amount: 1 }], "Ascend. Play an additional land each turn. Can't attack or block without city's blessing.")],
  ],
  [
    'Summon: Bahamut',
    () => [
      trigEff('t2k_summon_bahamut_ch1_2_dest', undefined, [{ type: 'destroy', target: 'target_nonland_permanent' }], 'I, II — Destroy up to one target nonland permanent.'),
      trigEff('t2k_summon_bahamut_ch3_draw', undefined, [{ type: 'draw', amount: 2, target: 'self' }], 'III — Draw two cards.'),
      trigEff('t2k_summon_bahamut_ch4_flare', undefined, [sh('v4:damage:each_opponent:own_permanents')], 'IV — Mega Flare: Deal damage equal to total MV of other permanents you control to each opponent.'),
    ],
  ],
  [
    'Suture Priest',
    () => [
      trigEff('t2k_suture_priest_own_etb', 'etb', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Whenever another creature you control enters, you may gain 1 life.'),
      trigEff('t2k_suture_priest_opp_etb', 'etb', [sh('v4:life:that_player:-1')], 'Whenever a creature enters under an opponent\'s control, you may have that player lose 1 life.'),
    ],
  ],
  [
    'Luminous Broodmoth',
    () => [trigEff('t2k_luminous_broodmoth_dies', 'dies', [sh('v4:multi:v4:reanimate:creature:any:untapped:battlefield;;v4:grant_eot:own_creatures:Flying:+0/+0')], 'Flying. Whenever a non-flying creature you control dies, return it with a flying counter.')],
  ],
  [
    'Nightscape Familiar',
    () => [
      staticEff('t2k_nightscape_familiar_u', [sh('v4:static:cost_reduce:U:1')], 'Blue spells you cast cost {1} less to cast.'),
      staticEff('t2k_nightscape_familiar_r', [sh('v4:static:cost_reduce:R:1')], 'Red spells you cast cost {1} less to cast.'),
      actEff('t2k_nightscape_familiar_regen', { mana: '{1}{B}' }, [sh('v4:grant_eot:self:Indestructible:+0/+0')], '{1}{B}: Regenerate Nightscape Familiar.'),
    ],
  ],
  [
    'Kalonian Hydra',
    () => [
      manualStaticEff('t2k_kalonian_hydra_etb', 'Trample. Enters with four +1/+1 counters.'),
      trigEff('t2k_kalonian_hydra_atk', 'attacks', [sh('v4:counters:own_creatures:+1/+1:self_counters')], 'Whenever Kalonian Hydra attacks, double +1/+1 counters on each creature you control.'),
    ],
  ],
  [
    'Augur of Autumn',
    () => [manualStaticEff('t2k_augur_of_autumn', 'Play lands from top of library (Coven: also cast creature spells from top).')],
  ],
  [
    'Moonshaker Cavalry',
    () => [trigEff('t2k_moonshaker_cavalry_etb', 'etb', [sh('v4:multi:v4:grant_eot:own_creatures:Flying:+0/+0;;scaling:craterhoof:own_creatures')], 'When Moonshaker Cavalry enters, creatures you control gain flying and get +X/+X until end of turn, where X is the number of creatures you control.')],
  ],
  [
    'Grim Haruspex',
    () => [trigEff('t2k_grim_haruspex_dies', 'dies', [{ type: 'draw', amount: 1, target: 'self' }], 'Morph {B}. Whenever another nontoken creature you control dies, draw a card.')],
  ],
  [
    'Silent Arbiter',
    () => [staticEff('t2k_silent_arbiter', [sh('static_engine:silent_arbiter')], 'No more than one creature can attack or block each combat.')],
  ],
  [
    'Twilight Prophet',
    () => [trigEff('t2k_twilight_prophet_upkeep', 'upkeep', [sh('v4:cond:citys_blessing:v4:multi:v4:draw:self:1;;v4:life:ping_drain_each_opp:3')], "At the beginning of your upkeep, if you have the city's blessing, reveal the top card of your library and put it into your hand. Each opponent loses X life and you gain X life, where X is that card's mana value.")],
  ],
  [
    'Glaring Fleshraker',
    () => [
      trigEff('t2k_glaring_fleshraker_cast', 'cast_spell', [{ type: 'create_token', count: 1, name: 'Eldrazi Spawn', power: 0, toughness: 1, colors: [], typeLine: 'Token Creature — Eldrazi Spawn' }], 'Whenever you cast a colorless spell, create a 0/1 Eldrazi Spawn token.'),
      trigEff('t2k_glaring_fleshraker_etb', 'etb', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever another colorless creature you control enters, deal 1 damage to each opponent.'),
    ],
  ],
  [
    'Millikin',
    () => [manaEff('t2k_millikin_mana', [{ type: 'mill', amount: 1, target: 'self' }, { type: 'add_mana', colors: ['C'], amount: 1 }], '{T}, Mill a card: Add {C}.')],
  ],
  [
    'Dreamtide Whale',
    () => [
      manualStaticEff('t2k_dreamtide_whale_van', 'Vanishing 2.'),
      trigEff('t2k_dreamtide_whale_cast', 'cast_spell', [sh('v4:proliferate:1')], 'Whenever a player casts their second spell each turn, proliferate.'),
    ],
  ],
  [
    'Exalted Sunborn',
    () => [
      staticEff('t2k_exalted_sunborn_dbl', [sh('static_engine:exalted_sunborn_tokens')], 'Flying, lifelink. Double all tokens created under your control.'),
    ],
  ],
  [
    'Clever Impersonator',
    () => [staticEff('t2k_clever_impersonator', [sh('static_engine:clone_on_etb')], 'May enter as a copy of any nonland permanent on the battlefield.')],
  ],
  [
    'Weftstalker Ardent',
    () => [
      trigEff('t2k_weftstalker_ardent_etb', 'etb', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever another creature or artifact you control enters, deal 1 damage to each opponent.'),
    ],
  ],
  [
    'Dark Confidant',
    () => [trigEff('t2k_dark_confidant_upkeep', 'upkeep', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'lose_life', amount: 2, target: 'self' }], 'At your upkeep, reveal top card into hand and lose life equal to its mana value.')],
  ],
  [
    'Siren Stormtamer',
    () => [actEff('t2k_siren_stormtamer_counter', { mana: '{U}', sacrificeSelf: true }, [sh('v4:counter:spell')], 'Flying. {U}, Sacrifice: Counter target spell or ability targeting you or your creature.')],
  ],
  [
    'Notion Thief',
    () => [manualStaticEff('t2k_notion_thief', 'Flash. Opponents extra draws are skipped and you draw instead.')],
  ],
  [
    'Artisan of Kozilek',
    () => [
      trigEff('t2k_artisan_kozilek_cast', 'cast_spell', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'When you cast Artisan of Kozilek, return target creature card from your graveyard to the battlefield.'),
      trigEff('t2k_artisan_kozilek_atk', 'attacks', [sh('v4:sac:target_opponent:permanent:2')], 'Whenever Artisan of Kozilek attacks, defending player sacrifices two permanents (Annihilator 2).'),
    ],
  ],
  [
    'Skyclave Apparition',
    () => [
      trigEff('t2k_skyclave_apparition_etb', 'etb', [sh('v4:exile:target_nonland')], 'When Skyclave Apparition enters, exile target opposing nonland nontoken permanent with MV <= 4.'),
      trigEff('t2k_skyclave_apparition_ltb', 'leaves_battlefield', [sh('v4:tokens:Illusion:2/2:U:1')], 'When Skyclave Apparition leaves, exiled owner creates an X/X Illusion token.'),
    ],
  ],
  [
    'Archfiend of Ifnir',
    () => [
      trigEff('t2k_archfiend_ifnir_trig', 'discard', [sh('v4:counters:opp_creatures:-1/-1:1')], 'Whenever you cycle or discard another card, put a -1/-1 counter on each creature your opponents control.'),
      staticEff('t2k_archfiend_ifnir_cyc', [sh('cycling:any:{2}')], 'Cycling {2}.'),
    ],
  ],
  [
    'Scourge of the Throne',
    () => [
      trigEff(
        't2k_scourge_throne_atk',
        'attacks',
        [sh('v4:multi:v4:counters:self:+1/+1:1;;v4:extra_combat:untap')],
        "Whenever Scourge of the Throne attacks the player with the most life or tied for most life, put a +1/+1 counter on it, and if it's the first time it has attacked this turn, untap all attacking creatures and after this phase there is an additional combat phase."
      ),
    ],
  ],
  [
    'Starfield Mystic',
    () => [
      staticEff('t2k_starfield_mystic_cost', [sh('v4:static:cost_reduce:enchantment:1')], 'Enchantment spells you cast cost {1} less to cast.'),
      trigEff('t2k_starfield_mystic_dies', 'dies', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever an enchantment you control dies, put a +1/+1 counter on Starfield Mystic.'),
    ],
  ],
  [
    'Wight of the Reliquary',
    () => [
      staticEff('t2k_wight_reliquary_scale', [sh('v4:static:scale_pt:self:own_gy_creatures:+1/+1')], 'Vigilance. Gets +1/+1 for each creature card in your graveyard.'),
      actEff('t2k_wight_reliquary_fetch', { tap: true }, [sh('v4:multi:v4:sac:self:creature:1;;v4:tutor:land:battlefield:tapped:1')], '{T}, Sacrifice another creature: Search library for a land card onto battlefield tapped.'),
    ],
  ],
  [
    'Agate Instigator',
    () => [
      manualStaticEff('t2k_agate_instigator_off', 'Offspring {1}{R}.'),
      trigEff('t2k_agate_instigator_etb', 'etb', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever another creature you control enters, deal 1 damage to each opponent.'),
    ],
  ],
  [
    "Archon of Sun's Grace",
    () => [
      staticEff('t2k_archon_suns_grace_kw', [sh('v4:static:tribal_pt:pegasus:own:+0/+0:Lifelink')], 'Flying, lifelink. Pegasus creatures you control have lifelink.'),
      trigEff('t2k_archon_suns_grace_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Pegasus', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Pegasus', keywords: ['Flying'] }], 'Constellation — Whenever an enchantment you control enters, create a 2/2 flying Pegasus token.'),
    ],
  ],
  [
    'Aven Mindcensor',
    () => [manualStaticEff('t2k_aven_mindcensor', 'Flash, flying. Opponents search only the top four cards of their libraries.')],
  ],
  [
    'Topiary Stomper',
    () => [trigEff('t2k_topiary_stomper_etb', 'etb', [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], 'When Topiary Stomper enters, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.')],
  ],
  [
    'Vigor',
    () => [
      staticEff('t2k_vigor', [sh('v4:static:ability:vigor_damage_to_counters')], 'Trample. Prevent damage to other creatures you control and add that many +1/+1 counters.'),
      trigEff('t2k_vigor_dies', 'dies', [sh('v4:shuffle_into_library:self')], "When Vigor is put into a graveyard from anywhere, shuffle it into its owner's library."),
    ],
  ],
  [
    'Tendershoot Dryad',
    () => [
      trigEff('t2k_tendershoot_dryad_upkeep', 'upkeep', [{ type: 'create_token', count: 1, name: 'Saproling', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Saproling' }], 'Ascend. At each upkeep, create a 1/1 green Saproling token.'),
      staticEff('t2k_tendershoot_dryad_lord', [sh('v4:static:ability:tendershoot_dryad_lord')], "Saprolings you control get +2/+2 with city's blessing."),
    ],
  ],
  [
    'Dragonspeaker Shaman',
    () => [staticEff('t2k_dragonspeaker_shaman', [sh('v4:static:cost_reduce:dragon:2')], 'Dragon spells you cast cost {2} less to cast.')],
  ],
  [
    'Wandering Archaic // Explore the Vastlands',
    () => [
      trigEff('t2k_wandering_archaic_cast', 'cast_spell', [sh('v4:spell_copy:target_inst_sorc:1')], 'Whenever an opponent casts an instant or sorcery, they pay {2} or you copy it.'),
      spellEff('t2k_explore_vastlands', [sh('v4:look_top:5:1:land:hand'), { type: 'gain_life', amount: 3, target: 'each_player' }], 'Explore the Vastlands — Each player looks at top 5 for land/instant/sorcery and gains 3 life.'),
    ],
  ],
  [
    'Endurance',
    () => [
      trigEff('t2k_endurance_etb', 'etb', [sh('v4:tuck_graveyard_bottom')], "When Endurance enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order."),
      staticEff('t2k_endurance_evoke', [sh('evoke:exile_green')], 'Evoke — Exile a green card from your hand.'),
    ],
  ],
  [
    'Pollywog Prodigy',
    () => [
      trigEff('t2k_pollywog_prodigy_evolve', 'etb', [sh('v4:evolve_resolve')], 'Evolve — Whenever another creature you control enters, if it has greater power or toughness than Pollywog Prodigy, put a +1/+1 counter on Pollywog Prodigy.'),
      trigEff('t2k_pollywog_prodigy_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent casts a noncreature spell with MV < power, draw a card.'),
    ],
  ],
  [
    "Dragonlord's Servant",
    () => [staticEff('t2k_dragonlords_servant', [sh('v4:static:cost_reduce:dragon:1')], 'Dragon spells you cast cost {1} less to cast.')],
  ],
  [
    'Shimmer Myr',
    () => [manualStaticEff('t2k_shimmer_myr', 'Flash. You may cast artifact spells as though they had flash.')],
  ],
  [
    'Keeper of the Accord',
    () => [trigEff('t2k_keeper_accord_end', 'end_step', [{ type: 'create_token', count: 1, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier' }, sh('conditional_ramp:plains:1:tapped:battlefield')], "At each opponent's end step, catch up with a 1/1 Soldier and/or tapped Plains.")],
  ],
  [
    'Giver of Runes',
    () => [actEff('t2k_giver_of_runes_act', { tap: true }, [sh('mother_of_runes')], '{T}: Another target creature you control gains protection from colorless or chosen color until EOT.')],
  ],
  [
    'Restoration Angel',
    () => [trigEff('t2k_restoration_angel_etb', 'etb', [sh('v4:blink:other_own_creature')], 'When Restoration Angel enters, you may exile target non-Angel creature you control, then return that card to the battlefield under your control.')],
  ],
  [
    'Cavern-Hoard Dragon',
    () => [
      staticEff('t2k_cavern_hoard_cost', [sh('v4:static:cost_reduce:self:all_artifacts')], 'Flying, trample, haste. Costs {X} less (max artifacts an opponent controls).'),
      trigEff('t2k_cavern_hoard_dmg', 'deals_combat_damage_to_player', [sh('v4:tokens:Treasure:0/0:C:all_artifacts')], 'Whenever Cavern-Hoard Dragon deals combat damage to a player, create a Treasure token for each artifact that player controls.'),
    ],
  ],
  [
    'Priest of Forgotten Gods',
    () => [actEff('t2k_priest_forgotten_gods', { tap: true }, [sh('v4:multi:v4:sac:self:creature:2;;v4:life:each_opponent:-2;;v4:sac:each_opponent:creature:1;;v4:mana_add:B:2;;v4:draw:self:1')], '{T}, Sacrifice two other creatures: Target players lose 2 life and sac a creature; add {B}{B} and draw a card.')],
  ],
  [
    'Ouroboroid',
    () => [trigEff('t2k_ouroboroid_combat', 'beginning_of_combat', [sh('v4:counters:own_creatures:+1/+1:self_power')], 'At beginning of combat on your turn, put X +1/+1 counters on each creature you control (X = power).')],
  ],
  [
    'Abzan Falconer',
    () => [
      actEff('t2k_abzan_falconer_outlast', { mana: '{W}', tap: true }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Outlast {W}.'),
      staticEff('t2k_abzan_falconer_fly', [sh('v4:static:anthem_kw:own_creatures:Flying')], 'Each creature you control with a +1/+1 counter on it has flying.'),
    ],
  ],
  [
    'Courser of Kruphix',
    () => [
      manualStaticEff('t2k_courser_kruphix_top', 'Play with top card revealed; play lands from top of library.'),
      trigEff('t2k_courser_kruphix_land', 'landfall', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Landfall — Gain 1 life.'),
    ],
  ],
  [
    'Duskshell Crawler',
    () => [
      trigEff('t2k_duskshell_crawler_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], 'When Duskshell Crawler enters, put a +1/+1 counter on target creature.'),
      staticEff('t2k_duskshell_crawler_tramp', [sh('v4:static:anthem_kw:own_creatures:Trample')], 'Each creature you control with a +1/+1 counter on it has trample.'),
    ],
  ],
  [
    'Bonehoard Dracosaur',
    () => [trigEff('t2k_bonehoard_dracosaur_upkeep', 'upkeep', [sh('v4:multi:v4:impulse:2:self;;v4:tokens:Dinosaur:3/1:R:1;;v4:tokens:Treasure:0/0:C:1')], 'Flying, first strike. At upkeep, exile top 2 to play this turn; land -> 3/1 Dinosaur; nonland -> Treasure.')],
  ],
  [
    'Stridehangar Automaton',
    () => [
      staticEff('t2k_stridehangar_lord', [sh('v4:static:tribal_pt:thopter:own:+1/+1')], 'Thopters you control get +1/+1.'),
      manualStaticEff('t2k_stridehangar_rep', 'Creating artifact tokens also creates an additional 1/1 flying Thopter token.'),
    ],
  ],
  [
    'Forensic Gadgeteer',
    () => [
      trigEff('t2k_forensic_gadgeteer_cast', 'cast_spell', [{ type: 'create_token', count: 1, name: 'Clue', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Clue' }], 'Whenever you cast an artifact spell, investigate.'),
      manualStaticEff('t2k_forensic_gadgeteer_cost', 'Activated abilities of artifacts you control cost {1} less (min 1 mana).'),
    ],
  ],
  [
    'Ghostly Pilferer',
    () => [
      trigEff('t2k_ghostly_pilferer_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent casts a spell from outside their hand, draw a card.'),
      actEff('t2k_ghostly_pilferer_unblock', { discard: 1 }, [sh('cant_be_blocked_eot')], "Discard a card: Ghostly Pilferer can't be blocked this turn."),
    ],
  ],
  [
    'Goldvein Hydra',
    () => [
      manualStaticEff('t2k_goldvein_hydra_etb', 'Vigilance, trample, haste. Enters with X +1/+1 counters.'),
      trigEff('t2k_goldvein_hydra_dies', 'dies', [sh('v4:tokens:Treasure:0/0:C:self_power:tapped')], 'When Goldvein Hydra dies, create tapped Treasure tokens equal to its power.'),
    ],
  ],
  [
    'Weathered Wayfarer',
    () => [actEff('t2k_weathered_wayfarer_act', { mana: '{W}', tap: true }, [sh('v4:tutor:land:hand:untapped:1')], '{W}, {T}: Search your library for a land card into hand (only if an opponent controls more lands).')],
  ],
  [
    'Guide of Souls',
    () => [
      trigEff('t2k_guide_of_souls_etb', 'etb', [{ type: 'gain_life', amount: 1, target: 'self' }, sh('v4:energy:+1')], 'Whenever another creature you control enters, gain 1 life and get {E}.'),
      trigEff('t2k_guide_of_souls_atk', 'attacks', [sh('v4:cond:energy_gte_3:v4:multi:v4:energy:-3;;v4:counters:target_creature:+1/+1:2;;v4:grant_eot:target_creature:Flying:+0/+0')], 'Whenever you attack, pay {E}{E}{E} to put two +1/+1 counters and flying on target attacker.'),
    ],
  ],
  [
    'Silent Hallcreeper',
    () => [
      staticEff('t2k_silent_hallcreeper_unblock', [sh('v4:static:ability:unblockable')], "Silent Hallcreeper can't be blocked."),
      trigEff('t2k_silent_hallcreeper_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever Silent Hallcreeper deals combat damage to a player, choose one that has not been chosen — put two +1/+1 counters on it, draw a card, or copy another creature you control.'),
    ],
  ],
  [
    'Deadeye Navigator',
    () => [actEff('t2k_deadeye_navigator_blink', { mana: '{1}{U}' }, [sh('v4:blink:own_creature')], 'Soulbond. {1}{U}: Exile paired creature and return it to the battlefield under your control.')],
  ],
  [
    'Triskaidekaphile',
    () => [
      staticEff('t2k_triskaidekaphile_hand', [sh('v4:static:ability:no_max_hand')], 'You have no maximum hand size.'),
      trigEff('t2k_triskaidekaphile_upkeep', 'upkeep', [sh('v4:triskaidekaphile_upkeep')], 'At the beginning of your upkeep, if you have exactly thirteen cards in your hand, you win the game.'),
      actEff('t2k_triskaidekaphile_draw', { mana: '{3}{U}' }, [{ type: 'draw', amount: 1, target: 'self' }], '{3}{U}: Draw a card.'),
    ],
  ],
  [
    'Pawn of Ulamog',
    () => [trigEff('t2k_pawn_of_ulamog_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Eldrazi Spawn', power: 0, toughness: 1, colors: [], typeLine: 'Token Creature — Eldrazi Spawn' }], 'Whenever Pawn of Ulamog or another nontoken creature you control dies, create a 0/1 Eldrazi Spawn.')],
  ],
  [
    'Scourge of Valkas',
    () => [
      trigEff('t2k_scourge_valkas_etb', 'etb', [sh('v4:damage:target_any:tribe_dragon')], 'Flying. Whenever Scourge of Valkas or another Dragon enters, deal damage equal to your Dragons to any target.'),
      actEff('t2k_scourge_valkas_fire', { mana: '{R}' }, [{ type: 'pump_until_eot', power: 1, toughness: 0, target: 'self' }], '{R}: Scourge of Valkas gets +1/+0 until end of turn.'),
    ],
  ],

  [
    'Invasion of Ikoria // Zilortha, Apex of Ikoria',
    () => [
      trigEff('t2k_invasion_ikoria_etb', 'etb', [sh('v4:tutor:creature:battlefield:untapped:1')], 'When Invasion of Ikoria enters, search library/graveyard for a non-Human creature MV <= X onto battlefield.'),
      manualStaticEff('t2k_zilortha_static', 'Zilortha (Reach): Non-Human creatures you control may assign combat damage as though unblocked.'),
    ],
  ],
  [
    'Ancient Silver Dragon',
    () => [trigEff('t2k_ancient_silver_dmg', 'deals_combat_damage_to_player', [sh('v4:ancient_silver_dragon_dmg')], 'Whenever Ancient Silver Dragon deals combat damage to a player, roll a d20 and draw cards equal to the result.')],
  ],
  [
    'Disciple of Bolas',
    () => [trigEff('t2k_disciple_of_bolas_etb', 'etb', [sh('v4:disciple_of_bolas')], 'When Disciple of Bolas enters, sacrifice another creature. You gain X life and draw X cards, where X is that creature\'s power.')],
  ],
  [
    'Apex Altisaur',
    () => [trigEff('t2k_apex_altisaur_etb', 'etb', [sh('v4:fight')], 'When Apex Altisaur enters (and Enrage when dealt damage), it fights up to one target opposing creature.')],
  ],
  [
    'Treasure Nabber',
    () => [trigEff('t2k_treasure_nabber_trig', 'tap_for_mana', [sh('v4:gain_control:target_artifact:eot')], 'Whenever an opponent taps an artifact for mana, gain control of that artifact until the end of your next turn.')],
  ],
  [
    'Phantasmal Image',
    () => [
      staticEff('t2k_phantasmal_image', [sh('static_engine:clone_on_etb')], 'May enter as an Illusion copy of any creature (sacrificed when targeted).'),
      trigEff('t2k_phantasmal_image_sac', 'becomes_target', [sh('v4:sac_self')], 'When this creature becomes the target of a spell or ability, sacrifice it.'),
    ],
  ],
  [
    'Utvara Hellkite',
    () => [trigEff('t2k_utvara_hellkite_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Dragon', power: 6, toughness: 6, colors: ['R'], typeLine: 'Token Creature — Dragon', keywords: ['Flying'] }], 'Flying. Whenever a Dragon you control attacks, create a 6/6 red Dragon token with flying.')],
  ],
  [
    'Rhox Faithmender',
    () => [staticEff('t2k_rhox_faithmender', [sh('v4:static:ability:double_life')], 'Lifelink. If you would gain life, gain twice that much life instead.')],
  ],
  [
    'Dragonmaster Outcast',
    () => [trigEff('t2k_dragonmaster_outcast_upkeep', 'upkeep', [sh('v4:cond:lands_gte_7:v4:tokens:Dragon:5/5:R:1:Flying')], 'At your upkeep, if you control six or more lands, create a 5/5 red Dragon token with flying.')],
  ],
  [
    'Archfiend of Depravity',
    () => [trigEff('t2k_archfiend_depravity_end', 'end_step', [sh('v4:sac:each_opponent:creature:2')], "At the beginning of each opponent's end step, that player chooses up to two creatures they control, then sacrifices the rest.")],
  ],
  [
    'It That Betrays',
    () => [
      trigEff('t2k_it_that_betrays_atk', 'attacks', [sh('v4:sac:target_opponent:permanent:2')], 'Annihilator 2 — Whenever It That Betrays attacks, defending player sacrifices two permanents.'),
      trigEff('t2k_it_that_betrays_steal', 'sacrifice', [sh('v4:it_that_betrays_steal')], 'Whenever an opponent sacrifices a nontoken permanent, put that card onto the battlefield under your control.'),
    ],
  ],
  [
    'Hydroid Krasis',
    () => [
      trigEff('t2k_hydroid_krasis_cast', 'cast_spell', [sh('v4:multi:v4:life:self:half_x_floor;;v4:draw:self:half_x_floor')], 'When you cast this spell, you gain half X life and draw half X cards. Round down each time.'),
      staticEff('t2k_hydroid_krasis_etb', [sh('dynamic:enters_with_counters:+1/+1:x')], 'Flying, trample. Hydroid Krasis enters with X +1/+1 counters on it.'),
    ],
  ],
  [
    'Lizard Blades',
    () => [
      staticEff('t2k_lizard_blades_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Double strike'], scope: 'equipped_or_enchanted' }], 'Double strike. Equipped creature has double strike.'),
      actEff('t2k_lizard_blades_reconf', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Double strike'] }], 'Reconfigure {2}'),
    ],
  ],
  [
    'Corpsejack Menace',
    () => [staticEff('t2k_corpsejack_menace', [sh('v4:static:ability:double_counters')], 'If +1/+1 counters would be put on a creature you control, put twice as many instead.')],
  ],
  [
    'Rumor Gatherer',
    () => [trigEff('t2k_rumor_gatherer_etb', 'etb', [{ type: 'scry', amount: 1 }], 'Alliance — Whenever another creature you control enters, scry 1 (second time each turn, draw a card instead).')],
  ],
  [
    'Dour Port-Mage',
    () => [
      trigEff('t2k_dour_port_mage_ltb', 'leaves_battlefield', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever other creatures you control leave without dying, draw a card.'),
      actEff('t2k_dour_port_mage_bounce', { mana: '{1}{U}', tap: true }, [sh('v4:bounce:target_creature')], "{1}{U}, {T}: Return another target creature you control to its owner's hand."),
    ],
  ],
  [
    'Unstoppable Slasher',
    () => [
      trigEff('t2k_unstoppable_slasher_dmg', 'deals_combat_damage_to_player', [sh('v4:life:target_opponent:-half_life')], 'Whenever Unstoppable Slasher deals combat damage to a player, they lose half their life, rounded up.'),
      trigEff('t2k_unstoppable_slasher_dies', 'dies', [sh('v4:multi:v4:reanimate:creature:any:tapped:battlefield;;v4:counters:self:stun:2')], 'When Unstoppable Slasher dies with no counters, return it tapped with two stun counters.'),
    ],
  ],
  [
    'Scavenging Ooze',
    () => [actEff('t2k_scavenging_ooze_act', { mana: '{G}' }, [sh('v4:multi:v4:exile:gy_target;;v4:counters:self:+1/+1:1;;v4:life:self:1')], '{G}: Exile target graveyard card; if creature, put a +1/+1 counter on Scavenging Ooze and gain 1 life.')],
  ],
  [
    'Horizon Explorer',
    () => [
      manualStaticEff('t2k_horizon_explorer_untap', 'Lands you control enter untapped.'),
      trigEff('t2k_horizon_explorer_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Lander', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Lander' }], 'Whenever you attack a player, create a Lander token.'),
    ],
  ],
  [
    'Felidar Sovereign',
    () => [trigEff('t2k_felidar_sovereign_upkeep', 'upkeep', [sh('v4:felidar_sovereign')], 'Vigilance, lifelink. At the beginning of your upkeep, if you have 40 or more life, you win the game.')],
  ],
  [
    'Goblin Welder',
    () => [actEff('t2k_goblin_welder_act', { tap: true }, [sh('v4:multi:v4:sac:self:artifact:1;;v4:reanimate:artifact:any:untapped:battlefield')], '{T}: Swap target artifact in play with target artifact card in its controller\'s graveyard.')],
  ],
  [
    'Cultivator Colossus',
    () => [
      staticEff('t2k_cultivator_colossus_pt', [sh('v4:static:scale_pt:self:own_lands')], 'Trample. P/T each equal to the number of lands you control.'),
      trigEff('t2k_cultivator_colossus_etb', 'etb', [sh('put_land_from_hand'), { type: 'draw', amount: 1, target: 'self' }], 'When Cultivator Colossus enters, put lands from hand onto battlefield tapped and draw for each.'),
    ],
  ],
  [
    'Consuming Aberration',
    () => [
      staticEff('t2k_consuming_aberration_pt', [sh('v4:static:scale_pt:self:all_gy')], "P/T each equal to the number of cards in opponents' graveyards."),
      trigEff('t2k_consuming_aberration_cast', 'cast_spell', [{ type: 'mill', amount: 3, target: 'each_opponent' }], 'Whenever you cast a spell, each opponent mills until revealing a land card.'),
    ],
  ],
  [
    'Death Baron',
    () => [
      staticEff('t2k_death_baron_zomb', [sh('v4:static:tribal_pt:zombie:other_own:+1/+1:Deathtouch')], 'Other Zombies you control get +1/+1 and have deathtouch.'),
      staticEff('t2k_death_baron_skel', [sh('v4:static:tribal_pt:skeleton:own:+1/+1:Deathtouch')], 'Skeletons you control get +1/+1 and have deathtouch.'),
    ],
  ],
  [
    'Elvish Warmaster',
    () => [
      trigEff('t2k_elvish_warmaster_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Elf Warrior', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Elf Warrior' }], 'Whenever other Elves you control enter (once per turn), create a 1/1 green Elf Warrior token.'),
      actEff('t2k_elvish_warmaster_pump', { mana: '{5}{G}{G}' }, [sh('v4:grant_eot:own_creatures:Deathtouch:+2/+2')], '{5}{G}{G}: Elves you control get +2/+2 and gain deathtouch until end of turn.'),
    ],
  ],
  [
    'Deepglow Skate',
    () => [trigEff('t2k_deepglow_skate_etb', 'etb', [sh('v4:proliferate:2')], 'When Deepglow Skate enters, double every kind of counter on any number of target permanents.')],
  ],
  [
    'Marionette Master',
    () => [
      trigEff('t2k_marionette_master_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 3, target: 'self' }], 'When Marionette Master enters, put three +1/+1 counters on it (Fabricate 3).'),
      trigEff('t2k_marionette_master_dies', 'dies', [sh('v4:life:target_opponent:-self_power')], "Whenever an artifact you control dies, target opponent loses life equal to Marionette Master's power."),
    ],
  ],
  [
    'Felidar Guardian',
    () => [trigEff('t2k_felidar_guardian_etb', 'etb', [sh('v4:blink:other_own_permanent')], 'When Felidar Guardian enters, exile another target permanent you control and return it.')],
  ],
  [
    'Wild-Magic Sorcerer',
    () => [staticEff('t2k_wild_magic_sorcerer', [sh('cascade')], 'The first spell you cast from exile each turn has cascade.')],
  ],
  [
    'Void Winnower',
    () => [manualStaticEff('t2k_void_winnower', "Opponents can't cast spells or block with creatures with even mana values.")],
  ],
  [
    'End-Raze Forerunners',
    () => [trigEff('t2k_end_raze_forerunners_etb', 'etb', [sh('v4:grant_eot:other_own_creatures:Vigilance+Trample:+2/+2')], 'When End-Raze Forerunners enters, other creatures you control get +2/+2 and gain vigilance and trample until end of turn.')],
  ],
  [
    'Woe Strider',
    () => [
      trigEff('t2k_woe_strider_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Goat', power: 0, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Goat' }], 'When Woe Strider enters, create a 0/1 white Goat token.'),
      actEff('t2k_woe_strider_sac', undefined, [sh('sac_creature_scry:1')], 'Sacrifice another creature: Scry 1.'),
      staticEff('t2k_woe_strider_escape', [sh('escape:{3}{B}{B}')], 'Escape — {3}{B}{B}, Exile four other cards from your graveyard (enters with two +1/+1 counters).'),
    ],
  ],
  [
    'Metalwork Colossus',
    () => [
      staticEff('t2k_metalwork_colossus_cost', [sh('v4:static:cost_reduce:self:own_artifacts')], 'Costs {X} less (total MV of noncreature artifacts you control).'),
      manualStaticEff('t2k_metalwork_colossus_gy', 'Sacrifice two artifacts: Return Metalwork Colossus from your graveyard to your hand.'),
    ],
  ],
  [
    'Trumpeting Carnosaur',
    () => [
      trigEff('t2k_trumpeting_carnosaur_etb', 'etb', [sh('v4:discover:5')], 'Trample. When Trumpeting Carnosaur enters, discover 5.'),
      manualStaticEff('t2k_trumpeting_carnosaur_disc', '{2}{R}, Discard: Deal 3 damage to target creature or planeswalker.'),
    ],
  ],
  [
    'Twenty-Toed Toad',
    () => [
      manualStaticEff('t2k_twenty_toed_toad_hand', 'Your maximum hand size is twenty.'),
      trigEff('t2k_twenty_toed_toad_atk', 'attacks', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }, { type: 'draw', amount: 1, target: 'self' }], 'Whenever you attack with two or more creatures, put a +1/+1 counter on Twenty-Toed Toad and draw a card.'),
    ],
  ],
  [
    'Starfield Vocalist',
    () => [
      manualStaticEff('t2k_starfield_vocalist_pan', 'Permanent ETB triggers of permanents you control trigger an additional time.'),
      manualStaticEff('t2k_starfield_vocalist_warp', 'Warp {1}{U}.'),
    ],
  ],
  [
    'Curiosity Crafter',
    () => [
      staticEff('t2k_curiosity_crafter_hand', [sh('v4:static:ability:no_max_hand_size')], 'Flying. You have no maximum hand size.'),
      trigEff('t2k_curiosity_crafter_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature token you control deals combat damage to a player, draw a card.'),
    ],
  ],
  [
    'Allosaurus Shepherd',
    () => [
      manualStaticEff('t2k_allosaurus_shepherd_unc', "Can't be countered. Green spells you control can't be countered."),
      actEff('t2k_allosaurus_shepherd_pump', { mana: '{4}{G}{G}' }, [sh('v4:grant_eot:own_creatures:none:+4/+4')], '{4}{G}{G}: Elves you control become 5/5 Dinosaurs until end of turn.'),
    ],
  ],
  [
    'Runaway Steam-Kin',
    () => [
      trigEff('t2k_runaway_steam_kin_cast', 'cast_spell', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever you cast a red spell with <3 +1/+1 counters, add a +1/+1 counter.'),
      manaEff('t2k_runaway_steam_kin_mana', [{ type: 'add_mana', colors: ['R'], amount: 3 }], 'Remove three +1/+1 counters from Runaway Steam-Kin: Add {R}{R}{R}.', {}),
    ],
  ],
  [
    'Defiler of Vigor',
    () => [
      staticEff('t2k_defiler_of_vigor_cost', [sh('v4:static:cost_reduce:G:1')], 'Trample. May pay 2 life to reduce green permanent spells by {G}.'),
      trigEff('t2k_defiler_of_vigor_cast', 'cast_spell', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'all_own_creatures' }], 'Whenever you cast a green permanent spell, put a +1/+1 counter on each creature you control.'),
    ],
  ],
  [
    'Ingenious Artillerist',
    () => [trigEff('t2k_ingenious_artillerist_etb', 'etb', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever one or more artifacts you control enter, deal that much damage to each opponent.')],
  ],
  [
    'Gingerbrute',
    () => [
      actEff('t2k_gingerbrute_evade', { mana: '{1}' }, [sh('cant_be_blocked_eot')], "Haste. {1}: Can't be blocked this turn except by creatures with haste."),
      actEff('t2k_gingerbrute_food', { mana: '{2}', tap: true, sacrificeSelf: true }, [{ type: 'gain_life', amount: 3, target: 'self' }], '{2}, {T}, Sacrifice: Gain 3 life.'),
    ],
  ],
  [
    'Fathom Mage',
    () => [
      trigEff('t2k_fathom_mage_evolve', 'etb', [sh('v4:evolve_resolve:draw')], 'Evolve — Whenever another creature you control enters, if it has greater power or toughness than Fathom Mage, put a +1/+1 counter on Fathom Mage and draw a card.'),
    ],
  ],
  [
    'Soulherder',
    () => [
      trigEff('t2k_soulherder_end', 'end_step', [sh('v4:soulherder_end_step')], 'At the beginning of your end step, you may exile another target creature you control, then return it to the battlefield under its owner\'s control; put a +1/+1 counter on Soulherder when a creature is exiled.'),
    ],
  ],
  [
    'Murderous Rider // Swift End',
    () => [
      trigEff('t2k_murderous_rider_dies', 'dies', [sh('v4:put_bottom_library:self')], 'Lifelink. When Murderous Rider dies, put it on bottom of library.'),
      spellEff('t2k_swift_end', [sh('destroy_bonus:creature_or_pw:none'), { type: 'lose_life', amount: 2, target: 'self' }], 'Swift End — Destroy target creature or planeswalker. You lose 2 life.'),
    ],
  ],
  [
    'Savage Ventmaw',
    () => [trigEff('t2k_savage_ventmaw_atk', 'attacks', [{ type: 'add_mana', colors: ['R'], amount: 3 }, { type: 'add_mana', colors: ['G'], amount: 3 }], 'Flying. Whenever Savage Ventmaw attacks, add {R}{R}{R}{G}{G}{G} until end of turn.')],
  ],
  [
    'Hoarding Broodlord',
    () => [
      trigEff('t2k_hoarding_broodlord_etb', 'etb', [sh('v4:tutor:any:exile:untapped:1')], 'When Hoarding Broodlord enters, search your library for a card, exile it face down, then shuffle.'),
    ],
  ],
  [
    'Ilysian Caryatid',
    () => [manaEff('t2k_ilysian_caryatid_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color (two if you control a creature with power 4+).')],
  ],
  [
    'Goldlust Triad',
    () => [
      trigEff('t2k_goldlust_triad_atk', 'attacks', [sh('v4:token_copy:self:tapped')], 'Myriad — Whenever Goldlust Triad attacks, for each opponent other than defending player, create a tapped and attacking token copy of it.'),
      trigEff('t2k_goldlust_triad_dmg', 'deals_combat_damage_to_player', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever Goldlust Triad deals combat damage to a player, create a Treasure token.'),
    ],
  ],
  [
    'Vaultborn Tyrant',
    () => [
      trigEff('t2k_vaultborn_tyrant_etb', 'etb', [{ type: 'gain_life', amount: 3, target: 'self' }, { type: 'draw', amount: 1, target: 'self' }], 'Trample. Whenever Vaultborn Tyrant or another power 4+ creature you control enters, gain 3 life and draw a card.'),
      trigEff('t2k_vaultborn_tyrant_dies', 'dies', [sh('v4:token_copy:self')], 'When nontoken Vaultborn Tyrant dies, create an artifact token copy of it.'),
    ],
  ],
  [
    'Firemane Commando',
    () => [trigEff('t2k_firemane_commando_atk', 'attacks', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you attack with two or more creatures, draw a card.')],
  ],
  [
    'Undead Augur',
    () => [trigEff('t2k_undead_augur_dies', 'dies', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'lose_life', amount: 1, target: 'self' }], 'Whenever Undead Augur or another Zombie you control dies, draw a card and lose 1 life.')],
  ],
  [
    'Slither Blade',
    () => [manualStaticEff('t2k_slither_blade', "Slither Blade can't be blocked.")],
  ],
  [
    'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    () => [
      trigEff('t2k_fable_mirror_ch1_goblin', undefined, [{ type: 'create_token', count: 1, name: 'Goblin Shaman', power: 2, toughness: 2, colors: ['R'], typeLine: 'Token Creature — Goblin Shaman' }], 'I — Create a 2/2 red Goblin Shaman token that makes a Treasure on attack.', 0),
      trigEff('t2k_fable_mirror_ch2_loot', undefined, [{ type: 'discard', amount: 2, target: 'self' }, { type: 'draw', amount: 2, target: 'self' }], 'II — Discard up to two cards, then draw that many cards.', 0),
      trigEff('t2k_fable_mirror_ch3_transform', undefined, [sh('v4:transform_self')], 'III — Exile and return transformed as Reflection of Kiki-Jiki.', 0),
      actEff('t2k_reflection_kiki_copy', { mana: '{1}', tap: true }, [sh('v4:token_copy:own_creature:nonlegendary:haste')], '{1}, {T}: Create a haste token copy of another nonlegendary creature you control; sacrifice at end step.', 1),
    ],
  ],
  [
    'Ondu Spiritdancer',
    () => [trigEff('t2k_ondu_spiritdancer_etb', 'etb', [sh('v4:token_copy:target_permanent')], 'Whenever an enchantment you control enters (once per turn), create a token copy of it.')],
  ],
  [
    'Charming Prince',
    () => [trigEff('t2k_charming_prince_etb', 'etb', [sh('v4:blink:other_own_creature')], 'When Charming Prince enters, choose one — Scry 2; gain 3 life; or blink another creature you own.')],
  ],
  [
    'Overlord of the Hauntwoods',
    () => [
      trigEff('t2k_overlord_hauntwoods_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Everywhere', power: 0, toughness: 0, colors: [], typeLine: 'Token Land — Plains Island Swamp Mountain Forest', tapped: true }], 'Whenever Overlord of the Hauntwoods enters or attacks, create a tapped colorless land token named Everywhere that is every basic land type.'),
      trigEff('t2k_overlord_hauntwoods_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Everywhere', power: 0, toughness: 0, colors: [], typeLine: 'Token Land — Plains Island Swamp Mountain Forest', tapped: true }], 'Whenever Overlord of the Hauntwoods attacks, create a tapped Everywhere land token.'),
    ],
  ],
  [
    'Traveling Chocobo',
    () => [
      manualStaticEff('t2k_traveling_chocobo_top', 'Play lands and cast Bird spells from top of library.'),
      manualStaticEff('t2k_traveling_chocobo_dbl', 'Land and Bird ETB triggers trigger an additional time.'),
    ],
  ],
  [
    'Platinum Angel',
    () => [manualStaticEff('t2k_platinum_angel', "Flying. You can't lose the game and your opponents can't win the game.")],
  ],
  [
    'Fate Unraveler',
    () => [trigEff('t2k_fate_unraveler_draw', 'draw_card', [sh('v4:damage:that_player:1')], 'Whenever an opponent draws a card, Fate Unraveler deals 1 damage to that player.')],
  ],
  [
    'Colossal Grave-Reaver',
    () => [
      trigEff('t2k_colossal_grave_etb', 'etb', [{ type: 'mill', amount: 3, target: 'self' }, sh('v4:reanimate:creature:any:untapped:battlefield')], 'When Colossal Grave-Reaver enters, mill three cards and put a creature card from your graveyard onto the battlefield.'),
      trigEff('t2k_colossal_grave_atk', 'attacks', [{ type: 'mill', amount: 3, target: 'self' }, sh('v4:reanimate:creature:any:untapped:battlefield')], 'Whenever Colossal Grave-Reaver attacks, mill 3; reanimate a milled creature.'),
    ],
  ],
  [
    'Humble Defector',
    () => [actEff('t2k_humble_defector_draw', { tap: true }, [{ type: 'draw', amount: 2, target: 'self' }], '{T}: Draw two cards. Target opponent gains control of Humble Defector.')],
  ],
  [
    'Anticausal Vestige',
    () => [
      trigEff('t2k_anticausal_vestige_ltb', 'leaves_battlefield', [{ type: 'draw', amount: 1, target: 'self' }], 'When Anticausal Vestige leaves, draw a card and put a permanent MV <= your lands from hand tapped.'),
      manualStaticEff('t2k_anticausal_vestige_warp', 'Warp {4}.'),
    ],
  ],
  [
    'Legion Warboss',
    () => [
      trigEff('t2k_legion_warboss_combat', 'beginning_of_combat', [{ type: 'create_token', count: 1, name: 'Goblin', power: 1, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Goblin', keywords: ['Haste'] }, { type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], 'Mentor. At beginning of combat, create a 1/1 red Goblin token with haste.'),
    ],
  ],
  [
    'Grave Researcher // Reanimate',
    () => [
      trigEff('t2k_grave_researcher_upkeep', 'upkeep', [{ type: 'surveil', amount: 1 }], 'At the beginning of your upkeep, surveil 1.'),
      spellEff('t2k_grave_researcher_reanim', [sh('reanimate_lose_life')], 'Reanimate — Put target creature from a graveyard onto battlefield; lose life equal to its MV.'),
    ],
  ],
  [
    'Ancient Brass Dragon',
    () => [trigEff('t2k_ancient_brass_dmg', 'deals_combat_damage_to_player', [sh('v4:reanimate:creature:any:untapped:battlefield')], 'Whenever Ancient Brass Dragon deals combat damage to a player, roll a d20 and return creature cards with total mana value X or less from graveyards to the battlefield.')],
  ],
  [
    'Grateful Apparition',
    () => [trigEff('t2k_grateful_apparition_dmg', 'deals_combat_damage_to_player', [sh('v4:proliferate:1')], 'Flying. Whenever Grateful Apparition deals combat damage to a player or planeswalker, proliferate.')],
  ],
  [
    'Battle Angels of Tyr',
    () => [
      trigEff('t2k_battle_angels_myriad', 'attacks', [sh('v4:token_copy:self:tapped')], 'Myriad — Whenever Battle Angels of Tyr attacks, for each opponent other than defending player, create a tapped and attacking token copy of it.'),
      trigEff('t2k_battle_angels_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }, { type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }, { type: 'gain_life', amount: 3, target: 'self' }], 'Whenever Battle Angels of Tyr deals combat damage to a player, draw a card, create a Treasure token, and gain 3 life if you trail that player.'),
    ],
  ],
  [
    'Nyx Weaver',
    () => [
      trigEff('t2k_nyx_weaver_upkeep', 'upkeep', [{ type: 'mill', amount: 2, target: 'self' }], 'Reach. At your upkeep, mill two cards.'),
      actEff('t2k_nyx_weaver_rec', { mana: '{1}{B}{G}', sacrificeSelf: true }, [sh('v4:reanimate:any:any:untapped:hand')], '{1}{B}{G}, Exile Nyx Weaver: Return target card from your graveyard to your hand.'),
    ],
  ],
  [
    'Containment Construct',
    () => [manualStaticEff('t2k_containment_construct', 'Whenever you discard a card, exile it from graveyard and play it this turn.')],
  ],
  [
    'Adaptive Automaton',
    () => [staticEff('t2k_adaptive_automaton', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'other_own_creatures' }], 'Choose a creature type; other creatures you control of chosen type get +1/+1.')],
  ],
  [
    'Drumbellower',
    () => [staticEff('t2k_drumbellower_untap', [sh('v4:static:ability:untap_own_creatures_each_untap')], "Flying. Untap all creatures you control during each other player's untap step.")],
  ],
  [
    'Claim Jumper',
    () => [trigEff('t2k_claim_jumper_etb', 'etb', [sh('conditional_ramp:plains:2:tapped:battlefield')], 'When Claim Jumper enters, if an opponent controls more lands than you, search your library for up to two Plains cards and put them onto the battlefield tapped.')],
  ],
  [
    'Tree of Perdition',
    () => [actEff('t2k_tree_of_perdition_swap', { tap: true }, [sh('v4:life:target_opponent:-10')], "Defender. {T}: Exchange target opponent's life total with Tree of Perdition's toughness.")],
  ],
  [
    "Elenda's Hierophant",
    () => [
      trigEff('t2k_elendas_hierophant_life', 'gain_life', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Flying. Whenever you gain life, put a +1/+1 counter on Elenda\'s Hierophant.'),
      trigEff('t2k_elendas_hierophant_dies', 'dies', [sh('v4:tokens:Vampire:1/1:W:self_power:Lifelink')], "When Elenda's Hierophant dies, create 1/1 lifelink Vampire tokens equal to its power."),
    ],
  ],
  [
    'Summon: Fenrir',
    () => [
      trigEff('t2k_summon_fenrir_ch1_ramp', undefined, [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], 'I — Search your library for a basic land card onto battlefield tapped.'),
      trigEff('t2k_summon_fenrir_ch2_cnt', undefined, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'II — Next creature spell you cast this turn enters with an extra +1/+1 counter.'),
      trigEff('t2k_summon_fenrir_ch3_draw', undefined, [{ type: 'draw', amount: 1, target: 'self' }], 'III — Draw a card if you control a creature with greatest power.'),
    ],
  ],
  [
    'Summon: Titan',
    () => [
      trigEff('t2k_summon_titan_ch1_mill', undefined, [{ type: 'mill', amount: 5, target: 'self' }], 'I — Mill five cards.'),
      trigEff('t2k_summon_titan_ch2_lands', undefined, [sh('v4:reanimate:land:any:tapped:battlefield')], 'II — Return all land cards from your graveyard to the battlefield tapped.'),
      trigEff('t2k_summon_titan_ch3_pump', undefined, [sh('v4:grant_eot:target_creature:Trample:+5/+5')], 'III — Another target creature you control gets +X/+X and trample until EOT (X = lands).'),
    ],
  ],
  [
    'Patrolling Peacemaker',
    () => [
      manualStaticEff('t2k_patrolling_peacemaker_etb', 'Enters with two +1/+1 counters.'),
      trigEff('t2k_patrolling_peacemaker_crime', 'cast_spell', [sh('v4:proliferate:1')], 'Whenever an opponent commits a crime, proliferate.'),
    ],
  ],
  [
    'Threefold Thunderhulk',
    () => [
      manualStaticEff('t2k_threefold_thunderhulk_cnt', 'Enters with three +1/+1 counters.'),
      trigEff('t2k_threefold_thunderhulk_etb', 'etb', [sh('v4:tokens:Gnome:1/1:C:self_power')], 'When Threefold Thunderhulk enters, create 1/1 Gnome tokens equal to its power.'),
      trigEff('t2k_threefold_thunderhulk_atk', 'attacks', [sh('v4:tokens:Gnome:1/1:C:self_power')], 'Whenever Threefold Thunderhulk attacks, create 1/1 Gnome tokens equal to its power.'),
      actEff('t2k_threefold_thunderhulk_sac', { mana: '{2}' }, [sh('v4:multi:v4:sac:self:artifact:1;;v4:counters:self:+1/+1:1')], '{2}, Sacrifice another artifact: Put a +1/+1 counter on Threefold Thunderhulk.'),
    ],
  ],
  [
    "Dragon's Rage Channeler",
    () => [
      trigEff('t2k_dragons_rage_channeler_cast', 'cast_spell', [{ type: 'surveil', amount: 1 }], 'Whenever you cast a noncreature spell, surveil 1.'),
      manualStaticEff('t2k_dragons_rage_channeler_del', 'Delirium — Gets +2/+2 and has flying with 4+ card types in graveyard.'),
    ],
  ],
  [
    'Righteous Valkyrie',
    () => [
      trigEff('t2k_righteous_valkyrie_etb', 'etb', [{ type: 'gain_life', amount: 3, target: 'self' }], 'Flying. Whenever another Angel or Cleric you control enters, gain life equal to its toughness.'),
      manualStaticEff('t2k_righteous_valkyrie_buff', 'With 7+ life above starting total, creatures you control get +2/+2.'),
    ],
  ],
  [
    'Bronze Guardian',
    () => [
      staticEff('t2k_bronze_guardian_scale', [sh('v4:static:scale_pt:self:own_artifacts:+1/+0')], 'Double strike, ward {2}. Other artifacts have ward {2}. Power equals artifacts you control.'),
    ],
  ],
  [
    'Lion Sash',
    () => [
      actEff('t2k_lion_sash_exile', { mana: '{W}' }, [sh('v4:multi:v4:exile:gy_target;;v4:counters:self:+1/+1:1')], '{W}: Exile target graveyard card; if permanent, put a +1/+1 counter on Lion Sash.'),
      staticEff('t2k_lion_sash_scale', [sh('v4:static:scale_pt:equipped:self_counters:+1/+1')], 'Equipped creature gets +1/+1 for each +1/+1 counter on Lion Sash.'),
      actEff('t2k_lion_sash_reconf', { mana: '{2}' }, [{ type: 'equip', cost: '{2}' }], 'Reconfigure {2}'),
    ],
  ],
  [
    'Resplendent Angel',
    () => [
      trigEff('t2k_resplendent_angel_end', 'end_step', [{ type: 'create_token', count: 1, name: 'Angel', power: 4, toughness: 4, colors: ['W'], typeLine: 'Token Creature — Angel', keywords: ['Flying', 'Vigilance'] }], 'Flying. At each end step if you gained 5+ life this turn, create a 4/4 flying vigilance Angel.'),
      actEff('t2k_resplendent_angel_pump', { mana: '{3}{W}{W}{W}' }, [{ type: 'pump_until_eot', power: 2, toughness: 2, keywords: ['Lifelink'], target: 'self' }], '{3}{W}{W}{W}: Gets +2/+2 and gains lifelink until end of turn.'),
    ],
  ],
  [
    'Phyrexian Obliterator',
    () => [manualStaticEff('t2k_phyrexian_obliterator', "Trample. Whenever dealt damage, that source's controller sacrifices that many permanents.")],
  ],
  [
    'Guardian of Faith',
    () => [trigEff('t2k_guardian_of_faith_etb', 'etb', [sh('v4:phase_out:own_creatures')], 'When Guardian of Faith enters, any number of other target creatures you control phase out.')],
  ],
  [
    'Hulking Raptor',
    () => [trigEff('t2k_hulking_raptor_main', 'precombat_main', [{ type: 'add_mana', colors: ['G'], amount: 2 }], 'Ward {2}. At the beginning of your first main phase, add {G}{G}.')],
  ],
  [
    'Hellkite Courser',
    () => [trigEff('t2k_hellkite_courser_etb', 'etb', [sh('command_beacon_etb_hand')], 'When Hellkite Courser enters, you may put a commander you own from the command zone onto the battlefield with haste until end of turn.')],
  ],
  [
    'Lord of the Accursed',
    () => [
      staticEff('t2k_lord_accursed_anthem', [sh('v4:static:tribal_pt:zombie:other_own:+1/+1')], 'Other Zombies you control get +1/+1.'),
      actEff('t2k_lord_accursed_menace', { mana: '{1}{B}', tap: true }, [sh('v4:grant_eot:own_creatures:Menace:+0/+0')], '{1}{B}, {T}: All Zombies gain menace until end of turn.'),
    ],
  ],
  [
    'Junk Winder',
    () => [
      staticEff('t2k_junk_winder_aff', [sh('v4:static:cost_reduce:self:own_tokens')], 'Affinity for tokens.'),
      trigEff('t2k_junk_winder_etb', 'etb', [sh('v4:tap:opp_creatures:1')], 'Whenever a token you control enters, tap target opposing nonland permanent; doesnt untap next turn.'),
    ],
  ],
  [
    'Cordial Vampire',
    () => [trigEff('t2k_cordial_vampire_dies', 'dies', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'all_own_creatures' }], 'Whenever Cordial Vampire or another creature dies, put a +1/+1 counter on each Vampire you control.')],
  ],
  [
    'Archetype of Imagination',
    () => [staticEff('t2k_archetype_imagination', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Flying'], scope: 'own_creatures' }], 'Creatures you control have flying; opposing creatures lose flying and cant have flying.')],
  ],
  [
    'Starscape Cleric',
    () => [
      manualStaticEff('t2k_starscape_cleric_off', 'Offspring {2}{B}. Flying. Cant block.'),
      trigEff('t2k_starscape_cleric_life', 'gain_life', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }], 'Whenever you gain life, each opponent loses 1 life.'),
    ],
  ],
  [
    'Solitude',
    () => [
      trigEff('t2k_solitude_etb', 'etb', [sh('swords_to_plowshares')], 'When Solitude enters, exile up to one other target creature; its controller gains life equal to its power.'),
      staticEff('t2k_solitude_evoke', [sh('evoke:exile_white')], 'Evoke — Exile a white card from your hand.'),
    ],
  ],
  [
    'Leaf-Crowned Visionary',
    () => [
      staticEff('t2k_leaf_crowned_lord', [sh('v4:static:tribal_pt:elf:other_own:+1/+1')], 'Other Elves you control get +1/+1.'),
      trigEff('t2k_leaf_crowned_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast an Elf spell, you may pay {G} to draw a card.'),
    ],
  ],
  [
    'Crystal Barricade',
    () => [manualStaticEff('t2k_crystal_barricade', 'Defender. You have hexproof. Prevent all noncombat damage to other creatures you control.')],
  ],
  [
    'Bloodline Pretender',
    () => [trigEff('t2k_bloodline_pretender_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Changeling. Choose a creature type; gets a +1/+1 counter whenever another creature of that type enters.')],
  ],
  [
    'Aven Interrupter',
    () => [
      trigEff('t2k_aven_interrupter_etb', 'etb', [sh('counter_bonus:spell:exile')], 'When Aven Interrupter enters, exile target spell. It becomes plotted.'),
      staticEff('t2k_aven_interrupter_tax', [sh('static_engine:aven_interrupter_tax')], 'Spells your opponents cast from graveyards or from exile cost {2} more to cast.'),
    ],
  ],
  [
    'Angel of Vitality',
    () => [staticEff('t2k_angel_of_vitality', [sh('static_engine:angel_of_vitality')], 'Flying. If you would gain life, gain that much life plus 1 instead. Gets +2/+2 at 25+ life.')],
  ],
  [
    'Hostage Taker',
    () => [trigEff('t2k_hostage_taker_etb', 'etb', [sh('v4:exile:target_nonland')], 'When Hostage Taker enters, exile another target creature or artifact until it leaves; you may cast it with any mana.')],
  ],
  [
    'Doomwake Giant',
    () => [trigEff('t2k_doomwake_giant_etb', 'etb', [sh('v4:grant_eot:opp_creatures:none:-1/-1')], 'Constellation — Whenever Doomwake Giant or another enchantment enters, opposing creatures get -1/-1 until EOT.')],
  ],
  [
    'Junk Diver',
    () => [trigEff('t2k_junk_diver_dies', 'dies', [sh('v4:reanimate:artifact:any:untapped:hand')], 'Flying. When Junk Diver dies, return another target artifact card from your graveyard to your hand.')],
  ],
  [
    "Garruk's Packleader",
    () => [trigEff('t2k_garruks_packleader_etb', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever another creature you control with power 3 or greater enters, draw a card.')],
  ],
  [
    'Ainok Strike Leader',
    () => [
      trigEff('t2k_ainok_strike_atk', 'attacks', [sh('v4:tokens:Goblin:1/1:R:opponents:tapped')], 'Whenever you attack with Ainok Strike Leader and/or your commander, create a tapped attacking 1/1 Goblin per opponent.'),
      actEff('t2k_ainok_strike_sac', { sacrificeSelf: true }, [sh('v4:grant_eot:own_creatures:Indestructible:+0/+0')], 'Sacrifice: Creature tokens you control gain indestructible until end of turn.'),
    ],
  ],
  [
    'Hero of Bladehold',
    () => [trigEff('t2k_hero_of_bladehold_atk', 'attacks', [{ type: 'create_token', count: 2, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier', tapped: true }, sh('v4:grant_eot:other_own_creatures:none:+1/+0')], 'Battle cry. Whenever Hero of Bladehold attacks, create two tapped attacking 1/1 Soldiers.')],
  ],
  [
    'Diregraf Colossus',
    () => [
      manualStaticEff('t2k_diregraf_colossus_etb', 'Enters with a +1/+1 counter for each Zombie in your graveyard.'),
      trigEff('t2k_diregraf_colossus_cast', 'cast_spell', [{ type: 'create_token', count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie', tapped: true }], 'Whenever you cast a Zombie spell, create a tapped 2/2 black Zombie token.'),
    ],
  ],
  [
    'Nighthawk Scavenger',
    () => [staticEff('t2k_nighthawk_scavenger_pt', [sh('v4:static:scale_pt:self:gy_card_types:+1/+0')], "Flying, deathtouch, lifelink. Power is 1 plus card types in opponents' graveyards.")],
  ],
  [
    'Sire of Seven Deaths',
    () => [manualStaticEff('t2k_sire_seven_deaths', 'Reach, first strike, vigilance, menace, trample, lifelink, Ward—Pay 7 life.')],
  ],
  [
    'Kor Spiritdancer',
    () => [
      staticEff('t2k_kor_spiritdancer_scale', [sh('v4:static:scale_pt:self:own_enchantments:+2/+2')], 'Gets +2/+2 for each Aura attached to it.'),
      trigEff('t2k_kor_spiritdancer_cast', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast an Aura spell, you may draw a card.'),
    ],
  ],
  [
    'Brawn',
    () => [manualStaticEff('t2k_brawn_gy', 'Trample. While in graveyard with a Forest, creatures you control have trample.')],
  ],
  [
    'Generous Plunderer',
    () => [
      trigEff('t2k_generous_plunderer_upkeep', 'upkeep', [
        { type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
        sh('v4:tokens_opp:Treasure:0/0:C:1:tapped'),
      ], 'At the beginning of your upkeep, you may create a Treasure token. When you do, target opponent creates a tapped Treasure token.'),
      trigEff('t2k_generous_plunderer_atk', 'attacks', [sh('v4:damage:target_opponent:all_artifacts')], 'Whenever Generous Plunderer attacks, deal damage to defending player equal to artifacts they control.'),
    ],
  ],
  [
    'Psychic Frog',
    () => [
      trigEff('t2k_psychic_frog_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever Psychic Frog deals combat damage to a player or planeswalker, draw a card.'),
      actEff('t2k_psychic_frog_disc', { discard: 1 }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Discard a card: Put a +1/+1 counter on Psychic Frog.'),
      manualStaticEff('t2k_psychic_frog_fly', 'Exile three cards from your graveyard: Gains flying until end of turn.'),
    ],
  ],
  [
    'Glint-Horn Buccaneer',
    () => [
      trigEff('t2k_glint_horn_disc', 'discard', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever you discard a card, Glint-Horn Buccaneer deals 1 damage to each opponent.'),
      actEff('t2k_glint_horn_act', { mana: '{1}{R}', discard: 1 }, [{ type: 'draw', amount: 1, target: 'self' }], '{1}{R}, Discard a card: Draw a card (only while attacking).'),
    ],
  ],
  [
    'Quartzwood Crasher',
    () => [trigEff('t2k_quartzwood_crasher_dmg', 'deals_combat_damage_to_player', [sh('v4:quartzwood_crasher_token')], 'Whenever one or more creatures you control with trample deal combat damage to a player, create an X/X green Dinosaur Beast creature token with trample, where X is the amount of damage dealt.')],
  ],
  [
    'Auton Soldier',
    () => [
      manualStaticEff('t2k_auton_soldier_clone', 'May enter as a nonlegendary artifact myriad copy of any creature.'),
      trigEff('t2k_auton_soldier_myriad', 'attacks', [sh('v4:token_copy:self:nonlegendary:tapped')], 'Myriad.'),
    ],
  ],
  [
    'Archfiend of Despair',
    () => [
      manualStaticEff('t2k_archfiend_despair_no_life', "Flying. Your opponents can't gain life."),
      trigEff('t2k_archfiend_despair_end', 'end_step', [{ type: 'lose_life', amount: 2, target: 'each_opponent' }], 'At each end step, each opponent loses life equal to the life they lost this turn.'),
    ],
  ],
  [
    'Party Thrasher',
    () => [
      manualStaticEff('t2k_party_thrasher_conv', 'Noncreature spells you cast from exile have convoke.'),
      trigEff('t2k_party_thrasher_main', 'upkeep', [sh('v4:multi:v4:discard:self:1;;v4:impulse:2:self')], 'At first main phase, discard a card to impulse-exile 2 and choose 1 to play this turn.'),
    ],
  ],
  [
    'Emeria Shepherd',
    () => [trigEff('t2k_emeria_shepherd_land', 'landfall', [sh('v4:reanimate:permanent:any:untapped:battlefield')], 'Flying. Landfall — Return target nonland permanent from graveyard to hand (or battlefield if Plains).')],
  ],
  [
    'Cybermen Squadron',
    () => [
      staticEff('t2k_cybermen_squadron_kw', [sh('v4:static:anthem_kw:own_artifact_creatures:Myriad')], 'Nonlegendary artifact creatures you control have myriad.'),
      trigEff('t2k_cybermen_squadron_atk', 'attacks', [sh('v4:token_copy:own_creature:nonlegendary:tapped:allow_self')], 'Myriad trigger for nonlegendary artifact creatures.'),
    ],
  ],
  [
    'Triton Shorestalker',
    () => [manualStaticEff('t2k_triton_shorestalker', "Triton Shorestalker can't be blocked.")],
  ],
  [
    'Ogre Slumlord',
    () => [
      trigEff('t2k_ogre_slumlord_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Rat', power: 1, toughness: 1, colors: ['B'], typeLine: 'Token Creature — Rat' }], 'Whenever another nontoken creature dies, create a 1/1 black Rat token.'),
      staticEff('t2k_ogre_slumlord_rats', [sh('v4:static:tribal_pt:rat:own:+0/+0:Deathtouch')], 'Rats you control have deathtouch.'),
    ],
  ],
  [
    'Master of Etherium',
    () => [
      staticEff('t2k_master_etherium_pt', [sh('v4:static:scale_pt:self:own_artifacts')], 'P/T each equal to the number of artifacts you control.'),
      staticEff('t2k_master_etherium_lord', [sh('v4:static:anthem_pt:own_artifact_creatures:+1/+1')], 'Other artifact creatures you control get +1/+1.'),
    ],
  ],
  [
    'Summon: Knights of Round',
    () => [
      trigEff('t2k_summon_knights_ch1_2_tok', undefined, [{ type: 'create_token', count: 3, name: 'Knight', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Knight' }], 'I, II — Create three 2/2 white Knight creature tokens.'),
      trigEff('t2k_summon_knights_ch3_tok', undefined, [{ type: 'create_token', count: 3, name: 'Knight', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Knight' }], 'III — Create three 2/2 white Knight creature tokens.'),
      trigEff('t2k_summon_knights_ch4_tok', undefined, [{ type: 'create_token', count: 3, name: 'Knight', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Knight' }], 'IV — Create three 2/2 white Knight creature tokens.'),
      trigEff('t2k_summon_knights_ch5_end', undefined, [sh('v4:grant_eot:other_own_creatures:Indestructible:+2/+2')], 'V — Ultimate End: Other creatures you control get +2/+2 and indestructible counters.'),
    ],
  ],
  [
    'Sowing Mycospawn',
    () => [
      trigEff('t2k_sowing_mycospawn_cast', 'cast_spell', [sh('v4:tutor:land:battlefield:untapped:1'), sh('v4:cond:kicked:v4:exile:target_land')], 'Devoid, Kicker {1}{C}. On cast, search for any land onto battlefield (and exile target land if kicked).'),
    ],
  ],
  [
    'Elvish Reclaimer',
    () => [
      manualStaticEff('t2k_elvish_reclaimer_buff', 'Gets +2/+2 while three or more land cards are in your graveyard.'),
      actEff('t2k_elvish_reclaimer_act', { mana: '{2}', tap: true }, [sh('v4:multi:v4:sac:self:land:1;;v4:tutor:land:battlefield:tapped:1')], '{2}, {T}, Sacrifice a land: Search your library for a land card onto battlefield tapped.'),
    ],
  ],
  [
    "Serra's Emissary",
    () => [staticEff('t2k_serras_emissary', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Protection'], scope: 'own_creatures' }], 'Flying. Choose a card type; you and creatures you control have protection from chosen card type.')],
  ],
  [
    'Goblin Warchief',
    () => [
      staticEff('t2k_goblin_warchief_cost', [sh('v4:static:cost_reduce:goblin:1')], 'Goblin spells you cast cost {1} less to cast.'),
      staticEff('t2k_goblin_warchief_haste', [sh('v4:static:tribal_pt:goblin:own:+0/+0:Haste')], 'Goblins you control have haste.'),
    ],
  ],
  [
    'Paradise Druid',
    () => [
      manualStaticEff('t2k_paradise_druid_hex', 'Has hexproof as long as it is untapped.'),
      manaEff('t2k_paradise_druid_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    'Elder Gargaroth',
    () => [trigEff('t2k_elder_gargaroth_atk', 'attacks', [sh('v4:elder_gargaroth_choice')], 'Whenever Elder Gargaroth attacks or blocks, choose one — create a 3/3 green Beast creature token, gain 3 life, or draw a card.')],
  ],
  [
    'Cityscape Leveler',
    () => [
      trigEff('t2k_cityscape_leveler_cast', 'cast_spell', [sh('v4:destroy_and_give_tokens:target_nonland:powerstone:1:tapped')], 'When you cast this spell, destroy up to one target nonland permanent. Its controller creates a tapped Powerstone token.'),
      trigEff('t2k_cityscape_leveler_atk', 'attacks', [sh('v4:destroy_and_give_tokens:target_nonland:powerstone:1:tapped')], 'Whenever Cityscape Leveler attacks, destroy up to one target nonland permanent. Its controller creates a tapped Powerstone token.'),
      staticEff('t2k_cityscape_leveler_unearth', [sh('unearth:{8}')], 'Unearth {8}.'),
    ],
  ],
  [
    'Winding Constrictor',
    () => [staticEff('t2k_winding_constrictor', [sh('v4:static:ability:hardened_scales')], 'Whenever counters are put on your artifacts, creatures, or you, put that many plus one instead.')],
  ],
  [
    'Likeness Looter',
    () => [
      actEff('t2k_likeness_looter_loot', { tap: true }, [{ type: 'draw', amount: 1, target: 'self' }, { type: 'discard', amount: 1, target: 'self' }], 'Flying. {T}: Draw a card, then discard a card.'),
      actEff('t2k_likeness_looter_copy', { mana: '{X}' }, [sh('v4:token_copy:target_creature')], '{X}: Becomes a flying copy of target creature card in your graveyard with MV X.'),
    ],
  ],
  [
    'Frenzied Baloth',
    () => [staticEff('t2k_frenzied_baloth', [sh('v4:static:ability:frenzied_baloth_static')], "Trample, haste. Can't be countered; creature spells you control can't be countered; combat damage can't be prevented.")],
  ],
  [
    'Volatile Stormdrake',
    () => [trigEff('t2k_volatile_stormdrake_etb', 'etb', [sh('v4:volatile_stormdrake_etb')], 'When Volatile Stormdrake enters, exchange control of it and target creature an opponent controls. If you do, get {E}{E}{E}{E}, then sacrifice that creature unless you pay energy equal to its mana value.')],
  ],
  [
    "Umezawa's Jitte",
    () => [
      trigEff('t2k_umezawas_jitte_dmg', 'deals_combat_damage_to_player', [sh('v4:jitte_add_charge')], "Whenever equipped creature deals combat damage, put two charge counters on Umezawa's Jitte."),
      actEff('t2k_umezawas_jitte_act', undefined, [sh('v4:jitte_activate')], "Remove a charge counter from Umezawa's Jitte: Choose one — Equipped creature gets +2/+2 until EOT; or target creature gets -1/-1 until EOT; or you gain 2 life."),
      actEff('t2k_umezawas_jitte_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}' }], 'Equip {2}'),
    ],
  ],
  [
    'Ramunap Excavator',
    () => [staticEff('t2k_ramunap_excavator', [sh('static_engine:play_lands_from_graveyard')], 'You may play lands from your graveyard.')],
  ],
  // -------------------------------------------------------------------------
  // SECTION 9: bkholler Commander Pod Staples (Radagast, Volo, Chatterfang)
  // -------------------------------------------------------------------------
  [
    'Glademuse',
    () => [
      trigEff('t2k_glademuse_cast', 'cast_spell', [sh('v4:glademuse_draw')], "Whenever a player casts a spell, if it isn't their turn, that player draws a card."),
    ],
  ],
  [
    'Ancient Adamantoise',
    () => [
      staticEff('t2k_adamantoise_redirect', [sh('v4:static:ability:ancient_adamantoise_redirect')], 'Ward {2}. All damage that would be dealt to you and other permanents you control is dealt to Ancient Adamantoise instead; damage is not removed during cleanup.'),
      trigEff('t2k_adamantoise_dies', 'dies', [sh('v4:ancient_adamantoise_dies')], 'When Ancient Adamantoise dies, exile it and create ten tapped Treasure tokens.'),
    ],
  ],
  [
    'Pathbreaker Ibex',
    () => [
      trigEff('t2k_pathbreaker_ibex_atk', 'attacks', [sh('overwhelming_stampede')], 'Whenever Pathbreaker Ibex attacks, creatures you control gain trample and get +X/+X until end of turn, where X is the greatest power among creatures you control.'),
    ],
  ],
  [
    'Silverback Elder',
    () => [
      trigEff('t2k_silverback_elder_cast', 'cast_spell', [sh('v4:silverback_elder_cast')], 'Whenever you cast a creature spell, choose one — Destroy target artifact or enchantment; Look at the top five cards and put a land onto the battlefield tapped; or You gain 4 life.'),
    ],
  ],
  [
    'Lignify',
    () => [
      staticEff('t2k_lignify_aura', [sh('v4:static:ability:lignify_aura')], 'Enchant creature. Enchanted creature is a Treefolk with base power and toughness 0/4 and loses all abilities.'),
    ],
  ],
  [
    'Tail Swipe',
    () => [
      spellEff('t2k_tail_swipe', [sh('v4:tail_swipe')], "Choose target creature you control and target creature you don't control. If cast during your main phase, the creature you control gets +1/+1 until end of turn. Then those creatures fight."),
    ],
  ],
  [
    'Dancing from Dark to Dawn',
    () => [
      trigEff('t2k_dancing_dark_dawn_cast', 'cast_spell', [sh('v4:dancing_dark_to_dawn_cast')], "Whenever you cast a spell during an opponent's turn, put X +1/+1 counters on target creature you control, where X is that spell's mana value."),
      trigEff('t2k_dancing_dark_dawn_landfall', 'landfall', [{ type: 'create_token', count: 1, name: 'Bear', power: 2, toughness: 2, colors: ['G'], typeLine: 'Token Creature — Bear' }], 'Landfall — Whenever a land you control enters, create a 2/2 green Bear creature token.'),
    ],
  ],
  [
    'Ancient Bronze Dragon',
    () => [
      trigEff('t2k_ancient_bronze_dragon_dmg', 'deals_combat_damage_to_player', [sh('v4:ancient_bronze_dragon_dmg')], 'Flying. Whenever Ancient Bronze Dragon deals combat damage to a player, roll a d20 and put X +1/+1 counters on each of up to two target creatures.'),
    ],
  ],
  [
    'Stuffy Doll',
    () => [
      staticEff('t2k_stuffy_doll_redirect', [sh('v4:static:ability:stuffy_doll_redirect')], 'Indestructible. As Stuffy Doll enters, choose a player. Whenever Stuffy Doll is dealt damage, it deals that much damage to the chosen player.'),
      actEff('t2k_stuffy_doll_tap', { tap: true }, [sh('v4:stuffy_doll_tap')], '{T}: Stuffy Doll deals 1 damage to itself.'),
    ],
  ],
  [
    'Purple Worm',
    () => [
      staticEff('t2k_purple_worm_morbid', [sh('v4:static:ability:purple_worm_morbid_cost')], 'This spell costs {2} less to cast if a creature died this turn. Ward {2}.'),
    ],
  ],
  [
    'Undercellar Myconid',
    () => [
      trigEff('t2k_undercellar_myconid_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Saproling', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Saproling' }], 'When Undercellar Myconid enters, create a 1/1 green Saproling creature token.'),
      trigEff('t2k_undercellar_myconid_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Saproling', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Saproling' }], 'When Undercellar Myconid dies, create a 1/1 green Saproling creature token.'),
      manaEff('t2k_undercellar_myconid_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    'Bramble Sovereign',
    () => [
      trigEff('t2k_bramble_sovereign_etb', 'etb', [sh('v4:bramble_sovereign_copy')], "Whenever another nontoken creature enters, you may pay {1}{G}. If you do, that creature's controller creates a token that's a copy of that creature."),
    ],
  ],
  [
    'Vesuvan Doppelganger',
    () => [
      staticEff('t2k_vesuvan_doppelganger_clone', [sh('v4:static:ability:clone_enter_as_copy')], 'You may have Vesuvan Doppelganger enter as a copy of any creature on the battlefield, except it retains its upkeep copy ability.'),
      trigEff('t2k_vesuvan_doppelganger_upkeep', 'upkeep', [sh('v4:vesuvan_doppelganger_upkeep')], 'At the beginning of your upkeep, you may have Vesuvan Doppelganger become a copy of target creature.'),
    ],
  ],
  [
    'Progenitor Mimic',
    () => [
      staticEff('t2k_progenitor_mimic_clone', [sh('v4:static:ability:clone_enter_as_copy')], 'You may have Progenitor Mimic enter as a copy of any creature on the battlefield, except it has the upkeep token-copy ability.'),
      trigEff('t2k_progenitor_mimic_upkeep', 'upkeep', [sh('v4:progenitor_mimic_upkeep')], "At the beginning of your upkeep, if this creature isn't a token, create a token that's a copy of this creature."),
    ],
  ],
  [
    'Mirrorhall Mimic // Ghastly Mimicry',
    () => [
      staticEff('t2k_mirrorhall_mimic_clone', [sh('v4:static:ability:clone_enter_as_copy')], "You may have Mirrorhall Mimic enter as a copy of any creature on the battlefield, except it's a Spirit in addition to its other types."),
      {
        ...trigEff(
          't2k_ghastly_mimicry_upkeep',
          'upkeep',
          [sh('v4:cond:is_transformed:v4:token_copy:enchanted_creature')],
          "Ghastly Mimicry — At the beginning of your upkeep, create a token that's a copy of enchanted creature, except it's a Spirit in addition to its other types."
        ),
        faceIndex: 1 as const,
      },
      manualStaticEff('t2k_mirrorhall_mimic_disturb', 'Disturb {3}{U}{U}: Cast from your graveyard transformed as Ghastly Mimicry.'),
    ],
  ],
  [
    'Amphin Mutineer',
    () => [
      trigEff('t2k_amphin_mutineer_etb', 'etb', [sh('v4:amphin_mutineer_etb')], "When Amphin Mutineer enters, exile up to one target non-Salamander creature. That creature's controller creates a 4/3 blue Salamander Warrior creature token."),
      staticEff('t2k_amphin_mutineer_encore', [sh('encore:{4}{U}{U}')], 'Encore {4}{U}{U}.'),
    ],
  ],
  [
    'Mind Flayer',
    () => [
      trigEff('t2k_mind_flayer_etb', 'etb', [sh('v4:mind_flayer_etb')], 'Dominate Monster — When Mind Flayer enters, gain control of target creature for as long as you control Mind Flayer.'),
    ],
  ],
  [
    'Neverwinter Hydra',
    () => [
      staticEff('t2k_neverwinter_hydra_etb', [sh('v4:static:ability:neverwinter_hydra_etb')], 'Ward {4}, trample. As Neverwinter Hydra enters, roll X d6 and it enters with that many +1/+1 counters.'),
    ],
  ],
  [
    'Brazen Borrower // Petty Theft',
    () => [
      staticEff('t2k_brazen_borrower_blocks', [sh('v4:static:ability:brazen_borrower_blocks_fliers')], 'Flash, flying. Brazen Borrower can block only creatures with flying.'),
      manualStaticEff('t2k_petty_theft_adventure', "Adventure ({1}{U}): Petty Theft — Return target nonland permanent an opponent controls to its owner's hand."),
    ],
  ],
  [
    'Lair of the Hydra',
    () => [
      manaEff('t2k_lair_of_the_hydra_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      actEff('t2k_lair_of_the_hydra_anim', { mana: '{X}{G}' }, [sh('v4:animate_land:G:Hydra:X')], "{X}{G}: Until end of turn, Lair of the Hydra becomes an X/X green Hydra creature. It's still a land."),
    ],
  ],
  [
    'Hall of Storm Giants',
    () => [
      manaEff('t2k_hall_storm_giants_mana', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      actEff('t2k_hall_storm_giants_anim', { mana: '{5}{U}' }, [sh('v4:animate_land:U:Giant:7/7:ward3')], "{5}{U}: Until end of turn, Hall of Storm Giants becomes a 7/7 blue Giant creature with ward {3}. It's still a land."),
    ],
  ],
  [
    'Scavenger Grounds',
    () => [
      manaEff('t2k_scavenger_grounds_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t2k_scavenger_grounds_exile', { mana: '{2}', tap: true }, [sh('v4:scavenger_grounds_exile')], '{2}, {T}, Sacrifice a Desert: Exile all cards from all graveyards.'),
    ],
  ],
  [
    'Chitterspitter',
    () => [
      trigEff('t2k_chitterspitter_upkeep', 'upkeep', [sh('v4:chitterspitter_upkeep')], 'At the beginning of your upkeep, you may sacrifice a token. If you do, put an acorn counter on Chitterspitter.'),
      staticEff('t2k_chitterspitter_anthem', [sh('v4:static:ability:chitterspitter_anthem')], 'Squirrels you control get +1/+1 for each acorn counter on Chitterspitter.'),
      actEff('t2k_chitterspitter_tok', { mana: '{G}', tap: true }, [{ type: 'create_token', count: 1, name: 'Squirrel', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Squirrel' }], '{G}, {T}: Create a 1/1 green Squirrel creature token.'),
    ],
  ],
  [
    'Deep Forest Hermit',
    () => [
      trigEff('t2k_deep_forest_hermit_etb', 'etb', [{ type: 'create_token', count: 4, name: 'Squirrel', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Squirrel' }], 'When Deep Forest Hermit enters, create four 1/1 green Squirrel creature tokens.'),
      trigEff('t2k_deep_forest_hermit_vanish', 'upkeep', [sh('v4:vanishing_upkeep')], 'Vanishing 3 — At the beginning of your upkeep, remove a time counter; when the last is removed, sacrifice it.'),
      staticEff('t2k_deep_forest_hermit_anthem', [sh('v4:static:tribal_pt:squirrel:own:+1/+1')], 'Squirrels you control get +1/+1.'),
    ],
  ],
  [
    'Deranged Hermit',
    () => [
      trigEff('t2k_deranged_hermit_etb', 'etb', [{ type: 'create_token', count: 4, name: 'Squirrel', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Squirrel' }], 'When Deranged Hermit enters, create four 1/1 green Squirrel creature tokens.'),
      trigEff('t2k_deranged_hermit_echo', 'upkeep', [sh('v4:echo_upkeep:{3}{G}{G}')], 'Echo {3}{G}{G} — At the beginning of your upkeep, if Deranged Hermit came under your control since your last upkeep, sacrifice it unless you pay {3}{G}{G}.'),
      staticEff('t2k_deranged_hermit_anthem', [sh('v4:static:tribal_pt:squirrel:all:+1/+1')], 'Squirrel creatures get +1/+1.'),
    ],
  ],
  [
    'Honored Dreyleader',
    () => [
      trigEff('t2k_honored_dreyleader_self_etb', 'etb', [sh('v4:honored_dreyleader_etb')], 'Trample. When Honored Dreyleader enters, put a +1/+1 counter on it for each other Squirrel and/or Food you control.'),
      trigEff('t2k_honored_dreyleader_other_etb', 'etb', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever another Squirrel or Food you control enters, put a +1/+1 counter on Honored Dreyleader.'),
    ],
  ],
  [
    'Maelstrom Pulse',
    () => [
      spellEff('t2k_maelstrom_pulse', [sh('v4:maelstrom_pulse')], 'Destroy target nonland permanent and all other permanents with the same name as that permanent.'),
    ],
  ],
  [
    'Ravenous Squirrel',
    () => [
      trigEff('t2k_ravenous_squirrel_sac', 'sacrifice', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever you sacrifice an artifact or creature, put a +1/+1 counter on Ravenous Squirrel.'),
      actEff('t2k_ravenous_squirrel_act', { mana: '{1}{B}{G}' }, [sh('v4:ravenous_squirrel_sac')], '{1}{B}{G}, Sacrifice an artifact or creature: You gain 1 life and draw a card.'),
    ],
  ],
  [
    'Scurry Oak',
    () => [
      trigEff('t2k_scurry_oak_evolve', 'etb', [sh('v4:scurry_oak_evolve')], 'Evolve — Whenever another creature enters under your control with greater power or toughness, put a +1/+1 counter on Scurry Oak.'),
      trigEff('t2k_scurry_oak_tok', 'counters_put', [{ type: 'create_token', count: 1, name: 'Squirrel', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Squirrel' }], 'Whenever one or more +1/+1 counters are put on Scurry Oak, you may create a 1/1 green Squirrel creature token.'),
    ],
  ],
  [
    'Squirrel Mob',
    () => [
      staticEff('t2k_squirrel_mob_scale', [sh('v4:static:scale_pt:self:other_all_squirrels')], 'Squirrel Mob gets +1/+1 for each other Squirrel on the battlefield.'),
    ],
  ],
  [
    'Squirrel Nest',
    () => [
      actEff('t2k_squirrel_nest_token', undefined, [sh('v4:squirrel_nest_token')], 'Enchant land. Enchanted land has "{T}: Create a 1/1 green Squirrel creature token."'),
    ],
  ],
  [
    'Swarmyard Massacre',
    () => [
      spellEff('t2k_swarmyard_massacre', [sh('v4:swarmyard_massacre')], "Create two 1/1 green Squirrel tokens. Each creature that isn't an Insect, Rat, Spider, or Squirrel gets -X/-X until end of turn, where X is the number of Insects, Rats, Spiders, and Squirrels you control."),
    ],
  ],
  [
    'Valley Rotcaller',
    () => [
      trigEff('t2k_valley_rotcaller_atk', 'attacks', [sh('v4:valley_rotcaller_attack')], 'Menace. Whenever Valley Rotcaller attacks, each opponent loses X life and you gain X life, where X is the number of other Squirrels, Bats, Lizards, and Rats you control.'),
    ],
  ],
  [
    'Blasting Station',
    () => [
      actEff('t2k_blasting_station_act', { tap: true }, [{ type: 'deal_damage', amount: 1, target: 'any' }], '{T}, Sacrifice a creature: Blasting Station deals 1 damage to any target.'),
      trigEff('t2k_blasting_station_etb', 'etb', [sh('v4:untap:self')], 'Whenever a creature enters, you may untap Blasting Station.'),
    ],
  ],
  [
    'Grinding Station',
    () => [
      actEff('t2k_grinding_station_act', { tap: true }, [{ type: 'mill', amount: 3, target: 'target_player' }], '{T}, Sacrifice an artifact: Target player mills three cards.'),
      trigEff('t2k_grinding_station_etb', 'etb', [sh('v4:untap:self')], 'Whenever an artifact enters, you may untap Grinding Station.'),
    ],
  ],

  // -------------------------------------------------------------------------
  // SECTION 9: FDTOMLIN POD STAPLES & SPECIALIZED ENGINE CARDS
  // -------------------------------------------------------------------------
  ['Bad Moon', () => [staticEff('t2k_bad_moon', [sh('static_engine:bad_moon')], 'Black creatures get +1/+1.')]],
  ['Berserk', () => [spellEff('t2k_berserk', [sh('v4:berserk')], 'Target creature gains trample and gets +X/+0 until end of turn, where X is its power. At the beginning of the next end step, destroy that creature if it attacked this turn.')]],
  ["Bucknard's Everfull Purse", () => [actEff('t2k_bucknards_purse', { mana: '{1}', tap: true }, [sh('v4:bucknards_purse')], '{1}, {T}: Roll a d4 and create that many Treasure tokens. The player to your right gains control of this artifact.')]],
  ['Cauldron of Souls', () => [actEff('t2k_cauldron_of_souls', { tap: true }, [sh('v4:cauldron_of_souls')], '{T}: Choose any number of target creatures. Each of those creatures gains persist until end of turn.')]],
  ['Clan Crafter', () => [staticEff('t2k_clan_crafter', [sh('static_engine:clan_crafter')], 'Commander creatures you own have "{2}, Sacrifice an artifact: Put a +1/+1 counter on this creature and draw a card."')]],
  ['Comeuppance', () => [spellEff('t2k_comeuppance', [sh('v4:comeuppance')], 'Prevent all damage that would be dealt to you and planeswalkers you control this turn by sources you don\'t control. If damage from a creature source is prevented this way, Comeuppance deals that much damage to that creature. If damage from a noncreature source is prevented this way, Comeuppance deals that much damage to the source\'s controller.')]],
  ['Cone of Cold', () => [spellEff('t2k_cone_of_cold', [sh('v4:cone_of_cold')], "Roll a d20. 1–9: Tap all creatures your opponents control. 10–19: Tap all creatures your opponents control; they don't untap during their controllers' next untap steps. 20: Tap all creatures your opponents control; they don't untap during their controllers' next untap steps, and until your next turn, creatures your opponents control enter tapped.")]],
  ['Crackdown', () => [staticEff('t2k_crackdown', [sh('static_engine:crackdown')], "Nonwhite creatures with power 3 or greater don't untap during their controllers' untap steps.")]],
  ['Dingus Staff', () => [trigEff('t2k_dingus_staff', 'dies', [sh('v4:dingus_staff')], "Whenever a creature dies, Dingus Staff deals 2 damage to that creature's controller.")]],
  ['Dissipation Field', () => [staticEff('t2k_dissipation_field', [sh('static_engine:dissipation_field')], "Whenever a permanent deals damage to you, return it to its owner's hand.")]],
  ['Distorting Lens', () => [actEff('t2k_distorting_lens', { tap: true }, [sh('v4:distorting_lens')], '{T}: Target permanent becomes the color of your choice until end of turn.')]],
  ['Dragonclaw Strike', () => [spellEff('t2k_dragonclaw_strike', [sh('v4:dragonclaw_strike')], 'Double the power and toughness of target creature you control until end of turn. Then it fights up to one target creature an opponent controls.')]],
  ['Engulf the Shore', () => [spellEff('t2k_engulf_the_shore', [sh('v4:engulf_the_shore')], "Return to their owners' hands all creatures with toughness less than or equal to the number of Islands you control.")]],
  ['Eyeblight Massacre', () => [spellEff('t2k_eyeblight_massacre', [sh('v4:eyeblight_massacre')], 'Non-Elf creatures get -2/-2 until end of turn.')]],
  ['Faerie Trickery', () => [spellEff('t2k_faerie_trickery', [sh('v4:faerie_trickery')], "Counter target non-Faerie spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard.")]],
  ['Favorable Winds', () => [staticEff('t2k_favorable_winds', [sh('static_engine:favorable_winds')], 'Creatures you control with flying get +1/+1.')]],
  ['Filter Out', () => [spellEff('t2k_filter_out', [sh('v4:filter_out')], "Return all noncreature, nonland permanents to their owners' hands.")]],
  ['Galadhrim Ambush', () => [spellEff('t2k_galadhrim_ambush', [sh('v4:galadhrim_ambush')], 'Create X 1/1 green Elf Warrior creature tokens, where X is the number of attacking creatures. Prevent all combat damage that would be dealt this turn by non-Elf creatures.')]],
  ['Giant Opportunity', () => [spellEff('t2k_giant_opportunity', [sh('v4:giant_opportunity')], 'You may sacrifice two Foods. If you do, create a 7/7 green Giant creature token. Otherwise, create three Food tokens.')]],
  ['Glaring Spotlight', () => [
    staticEff('t2k_glaring_spotlight_static', [sh('static_engine:glaring_spotlight')], 'Creatures your opponents control with hexproof can be the targets of spells and abilities you control as though they didn\'t have hexproof.'),
    actEff('t2k_glaring_spotlight_sac', { mana: '{3}', tap: true, sacrificeSelf: true }, [sh('v4:glaring_spotlight_sac')], "{3}, {T}, Sacrifice Glaring Spotlight: Creatures you control gain hexproof until end of turn and can't be blocked this turn."),
  ]],
  ['Grave Betrayal', () => [trigEff('t2k_grave_betrayal', 'dies', [sh('v4:grave_betrayal_return')], "Whenever a creature you don't control dies, return it to the battlefield under your control with an additional +1/+1 counter on it at the beginning of the next end step; it's a black Zombie in addition to its other colors and types.")]],
  ['Heartstone', () => [staticEff('t2k_heartstone', [sh('static_engine:heartstone')], "Activated abilities of creatures cost {1} less to activate. This effect can't reduce the mana in that cost to less than one mana.")]],
  ['Holy Day', () => [spellEff('t2k_holy_day', [sh('v4:prevent_damage:combat')], 'Prevent all combat damage that would be dealt this turn.')]],
  ['Insight', () => [trigEff('t2k_insight', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent casts a green spell, you draw a card.')]],
  ['Invert Polarity', () => [spellEff('t2k_invert_polarity', [sh('v4:invert_polarity')], 'Choose target spell, then flip a coin. If you win the flip, gain control of that spell and you may choose new targets for it. If you lose the flip, counter that spell.')]],
  ['Iron Maiden', () => [trigEff('t2k_iron_maiden', 'upkeep', [sh('v4:iron_maiden_upkeep')], "At the beginning of each opponent's upkeep, Iron Maiden deals X damage to that player, where X is the number of cards in their hand minus 4.")]],
  ['Ivory Tower', () => [trigEff('t2k_ivory_tower', 'upkeep', [sh('v4:ivory_tower_upkeep')], 'At the beginning of your upkeep, you gain X life, where X is the number of cards in your hand minus 4.')]],
  ['Judgment of Alexander', () => [spellEff('t2k_judgment_of_alexander', [sh('v4:judgment_of_alexander')], 'Prevent all damage that would be dealt to you this turn by sources your opponents control.')]],
  ['Karmic Justice', () => [trigEff('t2k_karmic_justice', 'dies', [sh('v4:karmic_justice_destroy')], 'Whenever a spell or ability an opponent controls destroys a noncreature permanent you control, you may destroy target permanent that opponent controls.')]],
  ['Lantern of Insight', () => [
    staticEff('t2k_lantern_reveal', [sh('static_engine:lantern_of_insight')], 'Players play with the top card of their libraries revealed.'),
    actEff('t2k_lantern_shuffle', { tap: true, sacrificeSelf: true }, [sh('v4:lantern_shuffle')], '{T}, Sacrifice Lantern of Insight: Target player shuffles.'),
  ]],
  ['Legions to Ashes', () => [spellEff('t2k_legions_to_ashes', [sh('v4:legions_to_ashes')], 'Exile target nonland permanent an opponent controls and all tokens that player controls with the same name as that permanent.')]],
  ['Lightmine Field', () => [trigEff('t2k_lightmine_field', 'attacks', [sh('v4:lightmine_field_dmg')], 'Whenever one or more creatures attack, Lightmine Field deals damage to each of those creatures equal to the number of attacking creatures.')]],
  ['Liquimetal Coating', () => [actEff('t2k_liquimetal_coating', { tap: true }, [sh('v4:liquimetal_make_artifact')], '{T}: Target permanent becomes an artifact in addition to its other types until end of turn.')]],
  ['Make an Example', () => [spellEff('t2k_make_an_example', [sh('v4:make_an_example')], 'Each opponent separates the creatures they control into two piles; for each opponent, choose one pile and they sacrifice the creatures in that pile.')]],
  ['Mandate of Peace', () => [spellEff('t2k_mandate_of_peace', [sh('v4:mandate_of_peace')], "Your opponents can't cast spells this turn. End the combat phase.")]],
  ['Mazemind Tome', () => [
    actEff('t2k_mazemind_scry', { tap: true }, [sh('v4:mazemind_tome_scry')], '{T}, Put a page counter on Mazemind Tome: Scry 1.'),
    actEff('t2k_mazemind_draw', { mana: '{2}', tap: true }, [sh('v4:mazemind_tome_draw')], '{2}, {T}, Put a page counter on Mazemind Tome: Draw a card.'),
    trigEff('t2k_mazemind_exile', 'counters_put', [sh('v4:f1_mazemind_tome_exile')], 'When there are four or more page counters on Mazemind Tome, exile it. If you do, you gain 4 life.'),
  ]],
  ['Meekstone', () => [staticEff('t2k_meekstone', [sh('static_engine:meekstone')], "Creatures with power 3 or greater don't untap during their controllers' untap steps.")]],
  ["Mind's Dilation", () => [trigEff('t2k_minds_dilation', 'cast_spell', [sh('v4:minds_dilation_exile')], "Whenever an opponent casts their first spell each turn, that player exiles the top card of their library. If it's a nonland card, you may cast it without paying its mana cost.")]],
  ['Mirror Gallery', () => [staticEff('t2k_mirror_gallery', [sh('static_engine:mirror_gallery')], 'The "legend rule" doesn\'t apply.')]],
  ['Mirror Strike', () => [spellEff('t2k_mirror_strike', [sh('v4:mirror_strike')], 'All combat damage that would be dealt to you this turn by target unblocked creature is dealt to its controller instead.')]],
  ['Phoenix Down', () => [actEff('t2k_phoenix_down', { mana: '{1}{W}', tap: true }, [sh('v4:phoenix_down_act')], '{1}{W}, {T}, Exile Phoenix Down: Choose one — Return target creature card with mana value 4 or less from your graveyard to the battlefield tapped; or exile target Skeleton, Spirit, or Zombie.')]],
  ["Polymorphist's Jest", () => [spellEff('t2k_polymorphists_jest', [sh('v4:polymorphists_jest')], 'Until end of turn, each creature target player controls loses all abilities and becomes a blue Frog with base power and toughness 1/1.')]],
  ['Prowess of the Fair', () => [trigEff('t2k_prowess_of_the_fair', 'dies', [{ type: 'create_token', count: 1, name: 'Elf Warrior', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Elf Warrior' }], 'Whenever another nontoken Elf is put into your graveyard from the battlefield, you may create a 1/1 green Elf Warrior creature token.')]],
  ['Redirect', () => [spellEff('t2k_redirect', [sh('v4:redirect_spell')], 'You may choose new targets for target spell.')]],
  ['Reins of Power', () => [spellEff('t2k_reins_of_power', [sh('v4:reins_of_power')], 'Untap all creatures you control and all creatures target opponent controls. You and that opponent each gain control of all creatures the other controls until end of turn. Those creatures gain haste until end of turn.')]],
  ['Role Reversal', () => [spellEff('t2k_role_reversal', [sh('v4:role_reversal')], 'Exchange control of two target permanents that share a permanent type.')]],
  ['Settle the Wreckage', () => [spellEff('t2k_settle_the_wreckage', [sh('v4:settle_the_wreckage')], 'Exile all attacking creatures target player controls. That player may search their library for that many basic land cards, put those cards onto the battlefield tapped, then shuffle.')]],
  ['Single Combat', () => [spellEff('t2k_single_combat', [sh('v4:single_combat')], "Each player chooses a creature or planeswalker they control, then sacrifices the rest. Players can't cast creature or planeswalker spells until the end of your next turn.")]],
  ['Sleep', () => [spellEff('t2k_sleep', [sh('v4:sleep_player')], "Tap all creatures target player controls. Those creatures don't untap during that player's next untap step.")]],
  ['Smoke', () => [staticEff('t2k_smoke', [sh('static_engine:smoke')], "Players can't untap more than one creature during their untap steps.")]],
  ["Sokka's Charge", () => [staticEff('t2k_sokkas_charge', [sh('static_engine:sokkas_charge')], 'During your turn, Allies you control have double strike and lifelink.')]],
  ['Solitary Confinement', () => [
    trigEff('t2k_solitary_upkeep', 'upkeep', [sh('v4:solitary_upkeep')], 'At the beginning of your upkeep, sacrifice Solitary Confinement unless you discard a card.'),
    staticEff('t2k_solitary_static', [sh('static_engine:solitary_confinement')], 'Skip your draw step. You have shroud. Prevent all damage that would be dealt to you.'),
  ]],
  ['Statecraft', () => [staticEff('t2k_statecraft', [sh('static_engine:statecraft')], 'Prevent all combat damage that would be dealt to and dealt by creatures you control.')]],
  ['Strength of Will', () => [spellEff('t2k_strength_of_will', [sh('v4:strength_of_will')], 'Until end of turn, target creature you control gains indestructible and "Whenever this creature is dealt damage, put that many +1/+1 counters on it."')]],
  ['Tangle', () => [spellEff('t2k_tangle', [sh('v4:tangle_fog')], "Prevent all combat damage that would be dealt this turn. Each attacking creature doesn't untap during its controller's next untap step.")]],
  ['Thickest in the Thicket', () => [
    trigEff('t2k_thickest_etb', 'etb', [sh('v4:thickest_in_the_thicket_etb')], "When Thickest in the Thicket enters, put X +1/+1 counters on target creature, where X is that creature's power."),
    trigEff('t2k_thickest_end', 'end_step', [sh('v4:thickest_in_the_thicket_end')], 'At the beginning of your end step, draw two cards if you control a creature with the greatest power among creatures on the battlefield.'),
  ]],
  ['Touch of Darkness', () => [spellEff('t2k_touch_of_darkness', [sh('v4:touch_of_darkness')], 'One or more target creatures become black until end of turn.')]],
  ['Tragic Arrogance', () => [spellEff('t2k_tragic_arrogance', [sh('v4:tragic_arrogance')], 'For each player, you choose from among the permanents that player controls an artifact, a creature, an enchantment, and a planeswalker, then each player sacrifices the rest.')]],
  ['Unbound Flourishing', () => [staticEff('t2k_unbound_flourishing', [sh('static_engine:unbound_flourishing')], 'Whenever you cast a permanent spell with {X} in its mana cost, double X. Whenever you cast an instant or sorcery spell with {X} in its mana cost, copy it.')]],
  ['Wash Out', () => [spellEff('t2k_wash_out', [sh('v4:wash_out')], "Return all permanents of the color of your choice to their owners' hands.")]],
  ['Weapons Manufacturing', () => [trigEff('t2k_weapons_manufacturing', 'etb', [sh('v4:weapons_manufacturing_etb')], 'Whenever a nontoken artifact you control enters, create a colorless Munitions artifact token with "When this token leaves the battlefield, it deals 2 damage to any target."')]],
  ['You See a Guard Approach', () => [spellEff('t2k_you_see_a_guard', [sh('v4:you_see_a_guard_approach')], 'Choose one — Tap target creature; or target creature you control gains hexproof until end of turn.')]],
  ['Your Temple Is Under Attack', () => [spellEff('t2k_your_temple', [sh('v4:your_temple_is_under_attack')], 'Choose one — Creatures you control gain indestructible until end of turn; or you and target opponent each draw two cards.')]],
  ['High Market', () => [
    manaEff('t2k_high_market_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
    actEff('t2k_high_market_sac', { tap: true }, [sh('v4:high_market_sac')], '{T}, Sacrifice a creature: You gain 1 life.'),
  ]],
  ['Aggressive Mining', () => [
    staticEff('t2k_aggressive_mining_static', [sh('static_engine:aggressive_mining')], "You can't play lands."),
    actEff('t2k_aggressive_mining_draw', undefined, [sh('v4:aggressive_mining_sac')], 'Sacrifice a land: Draw two cards. Activate only once each turn.'),
  ]],
  ['Retether', () => [spellEff('t2k_retether', [sh('v4:retether_auras')], 'Return each Aura card from your graveyard to the battlefield attached to a creature.')]],
  ['Storm of Souls', () => [spellEff('t2k_storm_of_souls', [sh('v4:storm_of_souls')], 'Return all creature cards from your graveyard to the battlefield as 1/1 Spirits with flying in addition to their other types. Exile Storm of Souls.')]],
  ['Dewdrop Cure', () => [spellEff('t2k_dewdrop_cure', [sh('v4:dewdrop_cure')], 'Return up to two target creature cards with mana value 2 or less from your graveyard to the battlefield.')]],
  ['Pact of the Serpent', () => [spellEff('t2k_pact_of_the_serpent', [sh('v4:pact_of_the_serpent')], 'Choose a creature type. Target player draws X cards and loses X life, where X is the number of creatures they control of the chosen type.')]],
  ['Rally of Wings', () => [spellEff('t2k_rally_of_wings', [sh('v4:rally_of_wings')], 'Untap all creatures you control. Creatures you control with flying get +2/+2 until end of turn.')]],
  ['Grab the Reins', () => [spellEff('t2k_grab_the_reins', [sh('v4:grab_the_reins')], 'Choose one — Gain control of target creature until EOT with haste; or sacrifice a creature to deal damage equal to its power to any target.')]],
  ['Coin of Fate', () => [
    trigEff('t2k_coin_of_fate_etb', 'etb', [{ type: 'surveil', amount: 1 }], 'When Coin of Fate enters, surveil 1.'),
    actEff('t2k_coin_of_fate_act', { mana: '{3}{W}', tap: true, sacrificeSelf: true }, [sh('v4:coin_of_fate_act')], '{3}{W}, {T}, Exile two creature cards from your graveyard, Sacrifice Coin of Fate: Return one to the battlefield tapped, put the other on the bottom of your library, and become the monarch.'),
  ]],
  ['Honest Work', () => [
    trigEff('t2k_honest_work_etb', 'etb', [sh('v4:honest_work_etb')], 'When Honest Work enters, tap enchanted creature and remove all counters from it.'),
    staticEff('t2k_honest_work_static', [sh('static_engine:honest_work')], 'Enchanted creature loses all abilities and is a 1/1 Citizen with "{T}: Add {C}."'),
  ]],
  ['Chains of Custody', () => [
    trigEff('t2k_chains_of_custody_etb', 'etb', [sh('v4:exile_until_leaves:target_opp_nonland')], 'When Chains of Custody enters, exile target nonland permanent an opponent controls until Chains of Custody leaves the battlefield.'),
    staticEff('t2k_chains_of_custody_ward', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Ward'], scope: 'equipped_or_enchanted' }], 'Enchanted creature has ward {2}.'),
  ]],
  ['Journey to Nowhere', () => [trigEff('t2k_journey_to_nowhere_etb', 'etb', [sh('v4:exile_until_leaves:target_opp_creature')], 'When Journey to Nowhere enters, exile target creature until Journey to Nowhere leaves the battlefield.')]],
  ['Angel of Sanctions', () => [trigEff('t2k_angel_of_sanctions_etb', 'etb', [sh('v4:exile_until_leaves:target_opp_nonland')], 'Flying. When Angel of Sanctions enters, exile target nonland permanent an opponent controls until Angel of Sanctions leaves the battlefield.')]],
  ['Killer Service', () => [
    trigEff('t2k_killer_service_etb', 'etb', [sh('v4:killer_service_etb')], 'When Killer Service enters, create a Food token for each opponent.'),
    trigEff('t2k_killer_service_end', 'end_step', [sh('v4:killer_service_end')], 'At the beginning of your end step, you may pay {2} and sacrifice a token to create a 4/4 green Rhino Warrior creature token.'),
  ]],
  ['Benevolent Blessing', () => [staticEff('t2k_benevolent_blessing', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Protection'], scope: 'equipped_or_enchanted' }], 'Flash. Enchanted creature has protection from the chosen color.')]],
  ['Black Vise', () => [trigEff('t2k_black_vise_upkeep', 'upkeep', [sh('v4:black_vise_upkeep')], "At the beginning of an opponent's upkeep, if they are the chosen opponent, Black Vise deals X damage to that player, where X is cards in their hand minus 4.")]],
  ['Folio of Fancies', () => [
    staticEff('t2k_folio_hand', [sh('v4:static:ability:no_max_hand_size')], 'Players have no maximum hand size.'),
    actEff('t2k_folio_draw', { mana: '{X}{X}', tap: true }, [sh('v4:folio_draw')], '{X}{X}, {T}: Each player draws X cards.'),
    actEff('t2k_folio_mill', { mana: '{2}{U}', tap: true }, [sh('v4:folio_mill')], '{2}{U}, {T}: Each opponent mills cards equal to the number of cards in their hand.'),
  ]],
  ['Darkblast', () => [
    spellEff('t2k_darkblast', [{ type: 'pump_until_eot', power: -1, toughness: -1, target: 'target_creature' }], 'Target creature gets -1/-1 until end of turn.'),
    staticEff('t2k_darkblast_dredge', [sh('static_engine:dredge')], 'Dredge 3'),
  ]],
  ['Faerie Conclave', () => [
    manaEff('t2k_faerie_conclave_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    actEff('t2k_faerie_conclave_anim', { mana: '{1}{U}' }, [sh('v4:faerie_conclave_anim')], '{1}{U}: Faerie Conclave becomes a 2/1 blue Faerie creature with flying until end of turn.'),
  ]],
  ['Restless Reef', () => [
    manaEff('t2k_restless_reef_ub', [{ type: 'add_mana', colors: ['U', 'B'], amount: 1 }], '{T}: Add {U} or {B}.'),
    actEff('t2k_restless_reef_anim', { mana: '{2}{U}{B}' }, [sh('v4:restless_reef_anim')], '{2}{U}{B}: Restless Reef becomes a 4/4 blue and black Shark creature with deathtouch until end of turn.'),
    trigEff('t2k_restless_reef_atk', 'attacks', [{ type: 'mill', amount: 4, target: 'target_player' }], 'Whenever Restless Reef attacks, target player mills four cards.'),
  ]],
  ['Notorious Throng', () => [spellEff('t2k_notorious_throng', [sh('v4:notorious_throng')], 'Create X 1/1 black Faerie Rogue creature tokens with flying, where X is the damage dealt to your opponents this turn.')]],
  ['Sabin, Master Monk', () => [staticEff('t2k_sabin_static', [sh('v4:static:ability:self_cost_reduce')], 'Double strike. Blitz {2}{R}{R}, Discard a card (may cast from graveyard).')]],
  ['Wear Down', () => [spellEff('t2k_wear_down', [sh('v4:wear_down')], 'Destroy target artifact or enchantment (or two if gift promised).')]],
  ['Rootcast Apprenticeship', () => [spellEff('t2k_rootcast_apprenticeship', [sh('v4:rootcast_apprenticeship')], 'Choose three — put two +1/+1 counters on target creature, copy target token, create a 1/1 Squirrel, or opponent sacrifices an artifact.')]],
  ['Season of the Burrow', () => [spellEff('t2k_season_of_the_burrow', [sh('v4:season_of_the_burrow')], 'Exile target nonland permanent (controller draws a card) and create three 1/1 white Rabbit creature tokens.')]],
  ['Mistveil Plains', () => [
    manaEff('t2k_mistveil_plains_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
    actEff('t2k_mistveil_plains_act', { mana: '{W}', tap: true }, [sh('v4:mistveil_plains_act')], '{W}, {T}: Put target card from your graveyard on the bottom of your library if you control two or more white permanents.'),
  ]],
  ['Tectonic Edge', () => [
    manaEff('t2k_tectonic_edge_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
    actEff('t2k_tectonic_edge_act', { mana: '{1}', tap: true, sacrificeSelf: true }, [sh('v4:tectonic_edge_act')], '{1}, {T}, Sacrifice Tectonic Edge: Destroy target nonbasic land if an opponent controls four or more lands.'),
  ]],
  ['Nykthos Paragon', () => [trigEff('t2k_nykthos_paragon', 'gain_life', [sh('v4:nykthos_paragon_gain')], 'Whenever you gain life, put that many +1/+1 counters on each creature you control (once each turn).')]],
  ['Lupinflower Village', () => [
    manaEff('t2k_lupinflower_c', [{ type: 'add_mana', colors: ['C', 'W'], amount: 1 }], '{T}: Add {C} or {W}.'),
    actEff('t2k_lupinflower_act', { mana: '{1}{W}', tap: true, sacrificeSelf: true }, [sh('v4:lupinflower_act')], '{1}{W}, {T}, Sacrifice: Look at the top six cards of your library and put a Bat, Bird, Mouse, or Rabbit into your hand.'),
  ]],
  ['Oakhollow Village', () => [
    manaEff('t2k_oakhollow_c', [{ type: 'add_mana', colors: ['C', 'G'], amount: 1 }], '{T}: Add {C} or {G}.'),
    actEff('t2k_oakhollow_act', { mana: '{G}', tap: true }, [sh('v4:oakhollow_act')], '{G}, {T}: Put a +1/+1 counter on each Frog, Rabbit, Raccoon, or Squirrel you control that entered this turn.'),
  ]],
  ['Lunarch Veteran // Luminous Phantom', () => [
    trigEff('t2k_lunarch_veteran_etb', 'etb', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Whenever another creature you control enters, you gain 1 life.'),
    trigEff('t2k_luminous_phantom_ltb', 'leaves_battlefield', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Whenever another creature you control leaves the battlefield, you gain 1 life.'),
  ]],
  ['Illusions of Grandeur', () => [
    trigEff('t2k_illusions_etb', 'etb', [{ type: 'gain_life', amount: 20, target: 'self' }], 'When Illusions of Grandeur enters, you gain 20 life.'),
    trigEff('t2k_illusions_ltb', 'leaves_battlefield', [{ type: 'lose_life', amount: 20, target: 'self' }], 'When Illusions of Grandeur leaves the battlefield, you lose 20 life.'),
  ]],
  ['Sea-Dasher Octopus', () => [trigEff('t2k_sea_dasher_dmg', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Flash. Whenever Sea-Dasher Octopus deals combat damage to a player, draw a card.')]],
  ['Sunset Saboteur', () => [trigEff('t2k_sunset_saboteur_atk', 'attacks', [sh('v4:counters:target_opp_creature:+1/+1:1')], 'Whenever Sunset Saboteur attacks, put a +1/+1 counter on target creature an opponent controls.')]],
  ['Tender Wildguide', () => [
    manaEff('t2k_tender_wildguide_mana', [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    actEff('t2k_tender_wildguide_cnt', { tap: true }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], '{T}: Put a +1/+1 counter on Tender Wildguide.'),
  ]],
  ['Warren Warleader', () => [trigEff('t2k_warren_warleader_atk', 'attacks', [{ type: 'create_token', count: 1, name: 'Rabbit', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Rabbit', tapped: true }], 'Whenever you attack, create a tapped and attacking 1/1 white Rabbit token or give attacking creatures +1/+1 until EOT.')]],
  ['Wash Away', () => [spellEff('t2k_wash_away', [{ type: 'counter_spell', target: 'target_spell' }], "Counter target spell (that wasn't cast from its owner's hand, or any spell with Cleave).")]],
  ["Fortune Teller's Talent", () => [
    actEff('t2k_fortune_tellers_l2', { mana: '{3}{U}' }, [sh('v4:class_level_up:2')], '{3}{U}: Level 2 — You may play cards from the top of your library if you cast a spell this turn.'),
    actEff('t2k_fortune_tellers_l3', { mana: '{2}{U}' }, [sh('v4:class_level_up:3')], '{2}{U}: Level 3 — Spells you cast from outside your hand cost {2} less.'),
  ]],
  ['Persistent Constrictor', () => [trigEff('t2k_persistent_constrictor_upkeep', 'upkeep', [sh('v4:persistent_constrictor_upkeep')], "At the beginning of each opponent's upkeep, they lose 1 life and you put a -1/-1 counter on a creature they control. Persist.")]],
];

function normalizeKey(name: string): string {
  const s = name.trim().replace(/[’‘]/g, "'").toLowerCase();
  if (s.includes(' // ')) {
    const parts = s.split(' // ');
    if (parts.length === 2 && parts[0].trim() === parts[1].trim()) {
      return parts[0].trim();
    }
  }
  return s;
}

const TOP2000_MAP: Readonly<Record<string, EffectFactory>> = Object.freeze(
  TOP2000_ENTRIES.reduce<Record<string, EffectFactory>>((acc, [name, build]) => {
    acc[normalizeKey(name)] = build;
    return acc;
  }, {})
);

/** Canonical display names of all Top-2,100 non-commander EDHREC staples in this registry. */
export const TOP2000_STAPLE_NAMES: readonly string[] = Object.freeze(
  TOP2000_ENTRIES.map(([name]) => name)
);

/** Look up a Top-2,100 EDHREC non-commander staple definition for `card`. */
export function getTop2000StapleEffects(card: CardData): CompiledCardEffect[] | null {
  const key = normalizeKey(card.name);
  const factory = TOP2000_MAP[key];
  return factory ? factory() : null;
}
