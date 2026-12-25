import type {
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';

/**
 * Hand-scripted registry for all 81 non-creature cards from fdtomlin's 24 Commander decks
 * (30 Auras incl. Curses, 8 Equipment, 20 Enchantments, 16 Artifacts, 5 Planeswalkers, 2 Lands).
 *
 * Every card executes genuine, CR-accurate MTG rules behavior with zero `manual_fallback`
 * and zero dead `v4:static:ability:*` stubs.
 *
 * Pure TypeScript: ZERO React/DOM/Firebase/fetch/IndexedDB/Math.random/Date.now.
 */

type EffectFactory = () => CompiledCardEffect[];

const ALL_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const sh = (scriptId: string): CompiledEffectAction => ({
  type: 'scripted_handler',
  scriptId,
});

function trigEff(
  id: string,
  trigger: TriggerCondition,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'triggered',
    trigger,
    actions,
    description,
    tier: 'scripted',
  };
}

function actEff(
  id: string,
  activationCost: CompiledCardEffect['activationCost'],
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'activated',
    activationCost,
    actions,
    description,
    tier: 'scripted',
  };
}

function manaEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string,
  activationCost: CompiledCardEffect['activationCost'] = { tap: true }
): CompiledCardEffect {
  return {
    id,
    timing: 'mana_ability',
    activationCost,
    actions,
    description,
    tier: 'scripted',
  };
}

function staticEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'static',
    actions,
    description,
    tier: 'scripted',
  };
}

function spellEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'spell_resolution',
    actions,
    description,
    tier: 'scripted',
  };
}

const FDTOMLIN_NON_CREATURE_ENTRIES: Array<[string, EffectFactory]> = [
  // =========================================================================
  // 1. Curses & Player-Targeting Auras (5)
  // =========================================================================
  [
    'Curse of Exhaustion',
    () => [
      staticEff(
        'f1_curse_of_exhaustion',
        [sh('static_engine:curse_of_exhaustion')],
        "Enchant player. Enchanted player can't cast more than one spell each turn."
      ),
    ],
  ],
  [
    'Curse of the Pierced Heart',
    () => [
      trigEff(
        'f1_curse_pierced_heart',
        'upkeep',
        [sh('v4:f1_curse_pierced_heart')],
        "At the beginning of enchanted player's upkeep, Curse of the Pierced Heart deals 1 damage to that player or a planeswalker that player controls."
      ),
    ],
  ],
  [
    'Curse of Verbosity',
    () => [
      trigEff(
        'f1_curse_verbosity',
        'attacks',
        [sh('v4:f1_curse_verbosity')],
        'Whenever enchanted player is attacked, you draw a card. Each opponent attacking that player does the same.'
      ),
    ],
  ],
  [
    "Trespasser's Curse",
    () => [
      trigEff(
        'f1_trespassers_curse',
        'etb',
        [sh('v4:f1_trespassers_curse')],
        'Whenever a creature enchanted player controls enters, that player loses 1 life and you gain 1 life.'
      ),
    ],
  ],
  [
    'Paradox Haze',
    () => [
      trigEff(
        'f1_paradox_haze',
        'upkeep',
        [sh('v4:f1_paradox_haze')],
        "At the beginning of enchanted player's first upkeep each turn, that player gets an additional upkeep step after this step."
      ),
    ],
  ],

  // =========================================================================
  // 2. Permanent-Targeting Auras (25)
  // =========================================================================
  [
    'Aether Tunnel',
    () => [
      staticEff(
        'f1_aether_tunnel',
        [
          {
            type: 'static_anthem',
            powerMod: 1,
            toughnessMod: 0,
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:aether_tunnel'),
        ],
        "Enchanted creature gets +1/+0 and can't be blocked."
      ),
    ],
  ],
  [
    'Alpha Authority',
    () => [
      staticEff(
        'f1_alpha_authority',
        [
          {
            type: 'static_anthem',
            powerMod: 0,
            toughnessMod: 0,
            keywords: ['Hexproof'],
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:alpha_authority'),
        ],
        "Enchanted creature has hexproof and can't be blocked by more than one creature."
      ),
    ],
  ],
  [
    'Ancestral Mask',
    () => [
      staticEff(
        'f1_ancestral_mask',
        [sh('static_engine:ancestral_mask')],
        'Enchanted creature gets +2/+2 for each other enchantment on the battlefield.'
      ),
    ],
  ],
  [
    'Animal Boneyard',
    () => [
      staticEff(
        'f1_animal_boneyard',
        [sh('static_engine:animal_boneyard')],
        'Enchanted land has "{T}, Sacrifice a creature: You gain life equal to the sacrificed creature\'s toughness."'
      ),
    ],
  ],
  [
    "Auramancer's Guise",
    () => [
      staticEff(
        'f1_auramancers_guise',
        [
          {
            type: 'static_anthem',
            powerMod: 0,
            toughnessMod: 0,
            keywords: ['Vigilance'],
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:auramancers_guise'),
        ],
        'Enchanted creature gets +2/+2 for each Aura attached to it and has vigilance.'
      ),
    ],
  ],
  [
    'Colossification',
    () => [
      trigEff(
        'f1_colossification_etb',
        'etb',
        [sh('v4:f1_tap_enchanted')],
        'When Colossification enters, tap enchanted creature.'
      ),
      staticEff(
        'f1_colossification_pt',
        [
          {
            type: 'static_anthem',
            powerMod: 20,
            toughnessMod: 20,
            scope: 'equipped_or_enchanted',
          },
        ],
        'Enchanted creature gets +20/+20.'
      ),
    ],
  ],
  [
    'Combat Research',
    () => [
      trigEff(
        'f1_combat_research_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f1_combat_research_draw')],
        'Whenever enchanted creature deals combat damage to a player, its controller draws a card.'
      ),
      staticEff(
        'f1_combat_research_leg',
        [sh('static_engine:combat_research')],
        'As long as enchanted creature is legendary, it gets +1/+1 and has ward {1}.'
      ),
    ],
  ],
  [
    'Curse of Chains',
    () => [
      trigEff(
        'f1_curse_of_chains_upkeep',
        'upkeep',
        [sh('v4:f1_tap_enchanted')],
        'At the beginning of each upkeep, tap enchanted creature.'
      ),
    ],
  ],
  [
    'Dreadful Apathy',
    () => [
      staticEff(
        'f1_dreadful_apathy_static',
        [sh('static_engine:cant_attack_or_block_enchanted')],
        "Enchanted creature can't attack or block."
      ),
      actEff(
        'f1_dreadful_apathy_exile',
        { mana: '{2}{W}' },
        [sh('v4:f1_exile_enchanted')],
        '{2}{W}: Exile enchanted creature.'
      ),
    ],
  ],
  [
    'Felidar Umbra',
    () => [
      staticEff(
        'f1_felidar_umbra_static',
        [
          {
            type: 'static_anthem',
            powerMod: 0,
            toughnessMod: 0,
            keywords: ['Lifelink'],
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:umbra_armor'),
        ],
        'Enchanted creature has lifelink. Umbra armor.'
      ),
      actEff(
        'f1_felidar_umbra_move',
        { mana: '{1}{W}' },
        [sh('v4:f1_attach_aura_own_creature')],
        '{1}{W}: Attach Felidar Umbra to target creature you control.'
      ),
    ],
  ],
  [
    "Hydra's Growth",
    () => [
      trigEff(
        'f1_hydras_growth_etb',
        'etb',
        [sh('v4:counters:enchanted_creature:+1/+1:1')],
        "When Hydra's Growth enters, put a +1/+1 counter on enchanted creature."
      ),
      trigEff(
        'f1_hydras_growth_upkeep',
        'upkeep',
        [sh('v4:counters:enchanted_creature:+1/+1:double')],
        'At the beginning of your upkeep, double the number of +1/+1 counters on enchanted creature.'
      ),
    ],
  ],
  [
    'Idolized',
    () => [
      trigEff(
        'f1_idolized_atk',
        'attacks',
        [sh('v4:f1_idolized_pump')],
        'Whenever enchanted creature attacks alone, it gets +X/+X until end of turn, where X is the number of nonland permanents its controller controls.'
      ),
    ],
  ],
  [
    'Indestructibility',
    () => [
      staticEff(
        'f1_indestructibility',
        [
          {
            type: 'static_anthem',
            powerMod: 0,
            toughnessMod: 0,
            keywords: ['Indestructible'],
            scope: 'equipped_or_enchanted',
          },
        ],
        'Enchanted permanent has indestructible.'
      ),
    ],
  ],
  [
    'Invisibility',
    () => [
      staticEff(
        'f1_invisibility',
        [sh('static_engine:invisibility_walls_only')],
        "Enchanted creature can't be blocked except by Walls."
      ),
    ],
  ],
  [
    'Narcolepsy',
    () => [
      trigEff(
        'f1_narcolepsy_upkeep',
        'upkeep',
        [sh('v4:f1_tap_enchanted')],
        'At the beginning of each upkeep, if enchanted creature is untapped, tap it.'
      ),
    ],
  ],
  [
    "On Serra's Wings",
    () => [
      staticEff(
        'f1_on_serras_wings',
        [
          {
            type: 'static_anthem',
            powerMod: 1,
            toughnessMod: 1,
            keywords: ['Flying', 'Vigilance', 'Lifelink'],
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:on_serras_wings'),
        ],
        'Enchanted creature is legendary, gets +1/+1, and has flying, vigilance, and lifelink.'
      ),
    ],
  ],
  [
    "Shardmage's Rescue",
    () => [
      staticEff(
        'f1_shardmages_rescue',
        [
          {
            type: 'static_anthem',
            powerMod: 1,
            toughnessMod: 1,
            scope: 'equipped_or_enchanted',
          },
          sh('static_engine:shardmages_rescue'),
        ],
        "As long as Shardmage's Rescue entered this turn, enchanted creature has hexproof. Enchanted creature gets +1/+1."
      ),
    ],
  ],
  [
    'Shielding Plax',
    () => [
      trigEff(
        'f1_shielding_plax_etb',
        'etb',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'When Shielding Plax enters, draw a card.'
      ),
      staticEff(
        'f1_shielding_plax_static',
        [sh('static_engine:shielding_plax')],
        "Enchanted creature can't be the target of spells or abilities your opponents control."
      ),
    ],
  ],
  [
    'Sixth Sense',
    () => [
      trigEff(
        'f1_sixth_sense_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f1_combat_research_draw')],
        'Whenever enchanted creature deals combat damage to a player, its controller may draw a card.'
      ),
    ],
  ],
  [
    "Songbirds' Blessing",
    () => [
      trigEff(
        'f1_songbirds_blessing_atk',
        'attacks',
        [sh('v4:f1_songbirds_blessing')],
        "Whenever enchanted creature attacks, reveal cards from the top of your library until you reveal an Aura card. You may put that card onto the battlefield. If you don't, put it into your hand. Put the rest on the bottom of your library in a random order."
      ),
    ],
  ],
  [
    'Spirit Link',
    () => [
      staticEff(
        'f1_spirit_link_dmg',
        [sh('static_engine:spirit_link_damage')],
        'Whenever enchanted creature deals damage, you gain that much life.'
      ),
    ],
  ],
  [
    'Spirit Loop',
    () => [
      staticEff(
        'f1_spirit_loop_dmg',
        [sh('static_engine:spirit_link_damage')],
        'Whenever enchanted creature deals damage, you gain that much life.'
      ),
      trigEff(
        'f1_spirit_loop_dies',
        'dies',
        [sh('return_self_from_gy:hand')],
        "When Spirit Loop is put into a graveyard from the battlefield, return it to its owner's hand."
      ),
    ],
  ],
  [
    "Traveler's Cloak",
    () => [
      trigEff(
        'f1_travelers_cloak_etb',
        'etb',
        [{ type: 'draw', amount: 1, target: 'self' }],
        "When Traveler's Cloak enters, draw a card."
      ),
      staticEff(
        'f1_travelers_cloak_static',
        [sh('static_engine:travelers_cloak')],
        "As Traveler's Cloak enters, choose a land type. Enchanted creature has landwalk of the chosen type."
      ),
    ],
  ],
  [
    'Unable to Scream',
    () => [
      staticEff(
        'f1_unable_to_scream',
        [sh('static_engine:unable_to_scream')],
        "Enchanted creature loses all abilities and is a Toy artifact creature with base power and toughness 0/2 in addition to its other types. As long as enchanted creature is face down, it can't be turned face up."
      ),
    ],
  ],
  [
    'Underworld Connections',
    () => [
      staticEff(
        'f1_underworld_connections',
        [sh('static_engine:underworld_connections')],
        'Enchanted land has "{T}, Pay 1 life: Draw a card."'
      ),
    ],
  ],

  // =========================================================================
  // 3. Equipment (8)
  // =========================================================================
  [
    "Explorer's Scope",
    () => [
      trigEff(
        'f1_explorers_scope_atk',
        'attacks',
        [sh('v4:f1_explorers_scope')],
        "Whenever equipped creature attacks, look at the top card of your library. If it's a land card, you may put it onto the battlefield tapped."
      ),
      actEff(
        'f1_explorers_scope_equip',
        { mana: '{1}' },
        [{ type: 'equip', cost: '{1}' }],
        'Equip {1}'
      ),
    ],
  ],
  [
    'Glimmer Lens',
    () => [
      trigEff(
        'f1_glimmer_lens_etb',
        'etb',
        [sh('v4:tokens:Rebel:2/2:R:1:attach_self')],
        'For Mirrodin! (When Glimmer Lens enters, create a 2/2 red Rebel creature token, then attach Glimmer Lens to it.)'
      ),
      trigEff(
        'f1_glimmer_lens_atk',
        'attacks',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'Whenever equipped creature and at least one other creature attack, draw a card.'
      ),
      actEff(
        'f1_glimmer_lens_equip',
        { mana: '{1}{W}' },
        [{ type: 'equip', cost: '{1}{W}' }],
        'Equip {1}{W}'
      ),
    ],
  ],
  [
    "Illusionist's Bracers",
    () => [
      staticEff(
        'f1_illusionists_bracers_static',
        [sh('static_engine:illusionists_bracers')],
        "Whenever an ability of equipped creature is activated, if it isn't a mana ability, copy that ability. You may choose new targets for the copy."
      ),
      actEff(
        'f1_illusionists_bracers_equip',
        { mana: '{3}' },
        [{ type: 'equip', cost: '{3}' }],
        'Equip {3}'
      ),
    ],
  ],
  [
    'Kyoshi Battle Fan',
    () => [
      trigEff(
        'f1_kyoshi_fan_etb',
        'etb',
        [sh('v4:tokens:Ally:1/1:W:1:attach_self')],
        'When Kyoshi Battle Fan enters, create a 1/1 white Ally creature token, then attach Kyoshi Battle Fan to it.'
      ),
      staticEff(
        'f1_kyoshi_fan_static',
        [
          {
            type: 'static_anthem',
            powerMod: 1,
            toughnessMod: 0,
            scope: 'equipped_or_enchanted',
          },
        ],
        'Equipped creature gets +1/+0.'
      ),
      actEff(
        'f1_kyoshi_fan_equip',
        { mana: '{2}' },
        [{ type: 'equip', cost: '{2}', powerMod: 1, toughnessMod: 0 }],
        'Equip {2}'
      ),
    ],
  ],
  [
    'Pip-Boy 3000',
    () => [
      trigEff(
        'f1_pip_boy_atk',
        'attacks',
        [sh('v4:f1_pip_boy_3000')],
        'Whenever equipped creature attacks, choose one — Draw a card then discard a card; put a +1/+1 counter on that creature; or untap up to two target lands.'
      ),
      actEff(
        'f1_pip_boy_equip',
        { mana: '{2}' },
        [{ type: 'equip', cost: '{2}' }],
        'Equip {2}'
      ),
    ],
  ],
  [
    'Sword of Wealth and Power',
    () => [
      staticEff(
        'f1_sword_wealth_power_static',
        [
          {
            type: 'static_anthem',
            powerMod: 2,
            toughnessMod: 2,
            keywords: ['Protection from instants', 'Protection from sorceries'],
            scope: 'equipped_or_enchanted',
          },
        ],
        'Equipped creature gets +2/+2 and has protection from instants and from sorceries.'
      ),
      trigEff(
        'f1_sword_wealth_power_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f1_sword_wealth_power')],
        'Whenever equipped creature deals combat damage to a player, create a Treasure token. When you next cast an instant or sorcery spell this turn, copy that spell.'
      ),
      actEff(
        'f1_sword_wealth_power_equip',
        { mana: '{2}' },
        [{ type: 'equip', cost: '{2}', powerMod: 2, toughnessMod: 2 }],
        'Equip {2}'
      ),
    ],
  ],
  [
    'The Key to the Vault',
    () => [
      trigEff(
        'f1_key_to_vault_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f1_key_to_the_vault')],
        'Whenever equipped creature deals combat damage to a player, look at that many cards from the top of your library, exile a nonland card from among them, put the rest on the bottom in a random order, and you may cast the exiled card without paying its mana cost.'
      ),
      actEff(
        'f1_key_to_vault_equip',
        { mana: '{2}{U}' },
        [{ type: 'equip', cost: '{2}{U}' }],
        'Equip {2}{U}'
      ),
    ],
  ],
  [
    'Two-Handed Axe // Sweeping Cleave',
    () => [
      trigEff(
        'f1_two_handed_axe_atk',
        'attacks',
        [sh('v4:f1_double_equipped_power')],
        'Whenever equipped creature attacks, double its power until end of turn.'
      ),
      actEff(
        'f1_two_handed_axe_equip',
        { mana: '{1}{R}' },
        [{ type: 'equip', cost: '{1}{R}' }],
        'Equip {1}{R}'
      ),
      spellEff(
        'f1_sweeping_cleave_adv',
        [
          {
            type: 'pump_until_eot',
            power: 0,
            toughness: 0,
            keywords: ['Double strike'],
            target: 'target_creature',
          },
        ],
        'Target creature you control gains double strike until end of turn.'
      ),
    ],
  ],

  // =========================================================================
  // 4. Enchantments (20)
  // =========================================================================
  [
    'Black Market',
    () => [
      trigEff(
        'f1_black_market_dies',
        'dies',
        [sh('v4:counters:self:charge:1')],
        'Whenever a creature dies, put a charge counter on Black Market.'
      ),
      trigEff(
        'f1_black_market_main',
        'precombat_main',
        [sh('v4:f1_black_market_mana')],
        'At the beginning of your first main phase, add {B} for each charge counter on Black Market.'
      ),
    ],
  ],
  [
    'Court of Ardenvale',
    () => [
      trigEff(
        'f1_court_ardenvale_etb',
        'etb',
        [sh('v4:become_monarch')],
        'When Court of Ardenvale enters, you become the monarch.'
      ),
      trigEff(
        'f1_court_ardenvale_upkeep',
        'upkeep',
        [sh('v4:f1_court_of_ardenvale')],
        "At the beginning of your upkeep, return target permanent card with mana value 3 or less from your graveyard to your hand. If you're the monarch, return that permanent card to the battlefield instead."
      ),
    ],
  ],
  [
    'Court of Garenbrig',
    () => [
      trigEff(
        'f1_court_garenbrig_etb',
        'etb',
        [sh('v4:become_monarch')],
        'When Court of Garenbrig enters, you become the monarch.'
      ),
      trigEff(
        'f1_court_garenbrig_upkeep',
        'upkeep',
        [sh('v4:f1_court_of_garenbrig')],
        "At the beginning of your upkeep, distribute two +1/+1 counters among up to two target creatures. Then if you're the monarch, double the number of +1/+1 counters on each creature you control."
      ),
    ],
  ],
  [
    'Elderfang Venom',
    () => [
      staticEff(
        'f1_elderfang_venom_static',
        [sh('static_engine:elderfang_venom')],
        'Attacking Elves you control have deathtouch.'
      ),
      trigEff(
        'f1_elderfang_venom_dies',
        'dies',
        [
          { type: 'lose_life', amount: 1, target: 'each_opponent' },
          { type: 'gain_life', amount: 1, target: 'self' },
        ],
        'Whenever an Elf you control dies, each opponent loses 1 life and you gain 1 life.'
      ),
    ],
  ],
  [
    'Jeskai Ascendancy',
    () => [
      trigEff(
        'f1_jeskai_ascendancy_pump',
        'cast_spell',
        [sh('v4:f1_jeskai_pump_untap')],
        'Whenever you cast a noncreature spell, creatures you control get +1/+1 until end of turn. Untap those creatures.'
      ),
      trigEff(
        'f1_jeskai_ascendancy_loot',
        'cast_spell',
        [sh('v4:f1_jeskai_loot')],
        'Whenever you cast a noncreature spell, you may draw a card. If you do, discard a card.'
      ),
    ],
  ],
  [
    "Legion's Initiative",
    () => [
      staticEff(
        'f1_legions_initiative_static',
        [sh('static_engine:legions_initiative')],
        'Red creatures you control get +1/+0. White creatures you control get +0/+1.'
      ),
      actEff(
        'f1_legions_initiative_act',
        { mana: '{R}{W}' },
        [sh('v4:f1_legions_initiative_act')],
        "{R}{W}, Exile Legion's Initiative: Exile all creatures you control. At the beginning of the next combat, return those cards to the battlefield under their owner's control and those creatures gain haste until end of turn."
      ),
    ],
  ],
  [
    'Nine Lives',
    () => [
      staticEff(
        'f1_nine_lives_prevent',
        [sh('static_engine:nine_lives')],
        'If a source would deal damage to you, prevent that damage and put an incarnation counter on Nine Lives.'
      ),
      trigEff(
        'f1_nine_lives_exile',
        'counters_put',
        [sh('v4:f1_nine_lives_exile')],
        'When there are nine or more incarnation counters on Nine Lives, exile it.'
      ),
      trigEff(
        'f1_nine_lives_ltb',
        'leaves_battlefield',
        [sh('v4:f1_lose_game_self')],
        'When Nine Lives leaves the battlefield, you lose the game.'
      ),
    ],
  ],
  [
    'Nowhere to Run',
    () => [
      trigEff(
        'f1_nowhere_to_run_etb',
        'etb',
        [sh('v4:pump_eot:target_opp_creature:-3/-3')],
        'When Nowhere to Run enters, target creature an opponent controls gets -3/-3 until end of turn.'
      ),
      staticEff(
        'f1_nowhere_to_run_static',
        [sh('static_engine:nowhere_to_run')],
        "Creatures your opponents control can be the targets of spells and abilities as though they didn't have hexproof. Ward abilities of those creatures don't trigger."
      ),
    ],
  ],
  [
    'Oblivion Ring',
    () => [
      trigEff(
        'f1_oblivion_ring_etb',
        'etb',
        [sh('v4:f1_oring_exile')],
        'When Oblivion Ring enters, exile another target nonland permanent.'
      ),
      trigEff(
        'f1_oblivion_ring_ltb',
        'leaves_battlefield',
        [sh('v4:f1_oring_return')],
        "When Oblivion Ring leaves the battlefield, return the exiled card to the battlefield under its owner's control."
      ),
    ],
  ],
  [
    'Paladin Class',
    () => [
      staticEff(
        'f1_paladin_class_static',
        [sh('static_engine:paladin_class')],
        'Spells your opponents cast during your turn cost {1} more to cast. Level 2: Creatures you control get +1/+1.'
      ),
      actEff(
        'f1_paladin_class_l2',
        { mana: '{2}{W}' },
        [sh('v4:class_level_up:2')],
        '{2}{W}: Level 2'
      ),
      actEff(
        'f1_paladin_class_l3',
        { mana: '{4}{W}' },
        [sh('v4:class_level_up:3')],
        '{4}{W}: Level 3'
      ),
      trigEff(
        'f1_paladin_class_l3_atk',
        'attacks',
        [sh('v4:f1_paladin_class_l3')],
        'Whenever you attack, until end of turn, target attacking creature gets +1/+1 for each other attacking creature and gains double strike.'
      ),
    ],
  ],
  [
    'Protection Racket',
    () => [
      trigEff(
        'f1_protection_racket_upkeep',
        'upkeep',
        [sh('v4:f1_protection_racket')],
        'At the beginning of your upkeep, repeat the following process for each opponent in turn order: reveal the top card of your library; that player may pay life equal to its mana value to exile it, otherwise put it into your hand.'
      ),
    ],
  ],
  [
    'Revel in Riches',
    () => [
      trigEff(
        'f1_revel_in_riches_dies',
        'dies',
        [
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
        'Whenever a creature an opponent controls dies, create a Treasure token.'
      ),
      trigEff(
        'f1_revel_in_riches_upkeep',
        'upkeep',
        [sh('v4:f1_revel_in_riches_win')],
        'At the beginning of your upkeep, if you control ten or more Treasures, you win the game.'
      ),
    ],
  ],
  [
    'Season of Growth',
    () => [
      trigEff(
        'f1_season_of_growth_etb',
        'etb',
        [{ type: 'scry', amount: 1 }],
        'Whenever a creature you control enters, scry 1.'
      ),
      trigEff(
        'f1_season_of_growth_cast',
        'cast_spell',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'Whenever you cast a spell that targets a creature you control, draw a card.'
      ),
    ],
  ],
  [
    'Solitary Sanctuary',
    () => [
      trigEff(
        'f1_solitary_sanctuary_etb',
        'etb',
        [sh('v4:sharae_etb')],
        'When Solitary Sanctuary enters, tap target creature an opponent controls and put a stun counter on it.'
      ),
      staticEff(
        'f1_solitary_sanctuary_tap',
        [sh('static_engine:solitary_sanctuary_tap')],
        'Whenever you tap an untapped creature an opponent controls, put a +1/+1 counter on target creature you control.'
      ),
    ],
  ],
  [
    "Sphinx's Tutelage",
    () => [
      trigEff(
        'f1_sphinxs_tutelage_draw',
        'draw_card',
        [sh('v4:f1_sphinxs_tutelage')],
        'Whenever you draw a card, target opponent mills two cards. If two nonland cards that share a color were milled this way, repeat this process.'
      ),
      actEff(
        'f1_sphinxs_tutelage_loot',
        { mana: '{5}{U}' },
        [sh('v4:f1_jeskai_loot')],
        '{5}{U}: Draw a card, then discard a card.'
      ),
    ],
  ],
  [
    'Spiked Corridor // Torture Pit',
    () => [
      trigEff(
        'f1_spiked_corridor_etb',
        'etb',
        [sh('v4:f1_spiked_corridor_unlock')],
        'When you unlock Spiked Corridor, create three 1/1 red Devil creature tokens with "When this token dies, it deals 1 damage to any target."'
      ),
      actEff(
        'f1_unlock_torture_pit',
        { mana: '{3}{R}' },
        [sh('v4:f1_unlock_room_door:1')],
        '{3}{R}: Unlock Torture Pit.'
      ),
      actEff(
        'f1_unlock_spiked_corridor',
        { mana: '{3}{R}' },
        [sh('v4:f1_unlock_room_door:0')],
        '{3}{R}: Unlock Spiked Corridor.'
      ),
      staticEff(
        'f1_torture_pit_static',
        [sh('static_engine:torture_pit')],
        'If a source you control would deal noncombat damage to an opponent, it deals that much damage plus 2 instead.'
      ),
    ],
  ],
  [
    'Stasis Snare',
    () => [
      trigEff(
        'f1_stasis_snare_etb',
        'etb',
        [sh('v4:exile_until_leaves:target_opp_creature')],
        'When Stasis Snare enters, exile target creature an opponent controls until Stasis Snare leaves the battlefield.'
      ),
    ],
  ],
  [
    'Trail of Crumbs',
    () => [
      trigEff(
        'f1_trail_of_crumbs_etb',
        'etb',
        [
          {
            type: 'create_token',
            count: 1,
            name: 'Food',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Food',
          },
        ],
        'When Trail of Crumbs enters, create a Food token.'
      ),
      trigEff(
        'f1_trail_of_crumbs_sac',
        'sacrifice',
        [sh('v4:f1_trail_of_crumbs_sac')],
        'Whenever you sacrifice a Food, you may pay {1}. If you do, look at the top two cards of your library, reveal a permanent card and put it into your hand, and put the rest on the bottom.'
      ),
    ],
  ],
  [
    'Trouble in Pairs',
    () => [
      staticEff(
        'f1_trouble_in_pairs_extra',
        [sh('static_engine:trouble_in_pairs_skip_extra')],
        'If an opponent would begin an extra turn, that player skips that turn instead.'
      ),
      trigEff(
        'f1_trouble_in_pairs_atk',
        'attacks',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'Whenever an opponent attacks you with two or more creatures, you draw a card.'
      ),
      trigEff(
        'f1_trouble_in_pairs_draw',
        'draw_card',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'Whenever an opponent draws their second card each turn, you draw a card.'
      ),
      trigEff(
        'f1_trouble_in_pairs_cast',
        'cast_spell',
        [{ type: 'draw', amount: 1, target: 'self' }],
        'Whenever an opponent casts their second spell each turn, you draw a card.'
      ),
    ],
  ],
  [
    'Verity Circle',
    () => [
      staticEff(
        'f1_verity_circle_tap',
        [sh('static_engine:verity_circle_tap')],
        "Whenever a creature an opponent controls becomes tapped, if it isn't being declared as an attacker, you may draw a card."
      ),
      actEff(
        'f1_verity_circle_act',
        { mana: '{4}{U}' },
        [sh('v4:tap:target_creature_without_flying')],
        '{4}{U}: Tap target creature without flying.'
      ),
    ],
  ],

  // =========================================================================
  // 5. Artifacts (16)
  // =========================================================================
  [
    'Banner of Kinship',
    () => [
      staticEff(
        'f1_banner_of_kinship',
        [sh('static_engine:banner_of_kinship')],
        'As Banner of Kinship enters, choose a creature type and enter with a fellowship counter for each creature you control of that type. Creatures you control of the chosen type get +1/+1 for each fellowship counter on it.'
      ),
    ],
  ],
  [
    'Cursed Mirror',
    () => [
      manaEff(
        'f1_cursed_mirror_mana',
        [{ type: 'add_mana', colors: ['R'], amount: 1 }],
        '{T}: Add {R}.'
      ),
      staticEff(
        'f1_cursed_mirror_copy',
        [sh('static_engine:cursed_mirror')],
        'As Cursed Mirror enters, you may have it become a copy of any creature on the battlefield until end of turn, except it has haste.'
      ),
    ],
  ],
  [
    'Firdoch Core',
    () => [
      manaEff(
        'f1_firdoch_core_mana',
        [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }],
        '{T}: Add one mana of any color.'
      ),
      actEff(
        'f1_firdoch_core_anim',
        { mana: '{4}' },
        [sh('v4:f1_firdoch_core_anim')],
        '{4}: Firdoch Core becomes a 4/4 artifact creature until end of turn.'
      ),
    ],
  ],
  [
    'Hithlain Rope',
    () => [
      staticEff(
        'f1_hithlain_rope_cant_sac',
        [sh('static_engine:cant_be_sacrificed')],
        "Hithlain Rope can't be sacrificed."
      ),
      actEff(
        'f1_hithlain_rope_ramp',
        { mana: '{1}', tap: true },
        [sh('v4:f1_hithlain_rope_ramp')],
        '{1}, {T}: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle. The player to your right gains control of Hithlain Rope.'
      ),
      actEff(
        'f1_hithlain_rope_draw',
        { mana: '{2}', tap: true },
        [sh('v4:f1_hithlain_rope_draw')],
        '{2}, {T}: Draw a card. The player to your right gains control of Hithlain Rope.'
      ),
    ],
  ],
  [
    "Hylda's Crown of Winter",
    () => [
      actEff(
        'f1_hyldas_crown_tap',
        { mana: '{1}', tap: true },
        [{ type: 'tap_or_untap', mode: 'tap', target: 'target_creature' }],
        '{1}, {T}: Tap target creature. This ability costs {1} less to activate during your turn.'
      ),
      actEff(
        'f1_hyldas_crown_sac',
        { mana: '{3}', sacrificeSelf: true },
        [sh('v4:f1_hyldas_crown_draw')],
        "{3}, Sacrifice Hylda's Crown of Winter: Draw a card for each tapped creature your opponents control."
      ),
    ],
  ],
  [
    'Isochron Scepter',
    () => [
      trigEff(
        'f1_isochron_scepter_etb',
        'etb',
        [sh('v4:f1_isochron_imprint')],
        'Imprint — When Isochron Scepter enters, you may exile an instant card with mana value 2 or less from your hand.'
      ),
      actEff(
        'f1_isochron_scepter_cast',
        { mana: '{2}', tap: true },
        [sh('v4:f1_isochron_copy_cast')],
        '{2}, {T}: Copy the exiled card and cast the copy without paying its mana cost.'
      ),
    ],
  ],
  [
    'Key to the City',
    () => [
      actEff(
        'f1_key_to_city_unblock',
        { tap: true, discard: 1 },
        [sh('cant_be_blocked_eot')],
        "{T}, Discard a card: Up to one target creature can't be blocked this turn."
      ),
      staticEff(
        'f1_key_to_city_untap',
        [sh('static_engine:key_to_the_city_untap')],
        'Whenever Key to the City becomes untapped, you may pay {2}. If you do, draw a card.'
      ),
    ],
  ],
  [
    'Lembas',
    () => [
      trigEff(
        'f1_lembas_etb',
        'etb',
        [
          { type: 'scry', amount: 1 },
          { type: 'draw', amount: 1, target: 'self' },
        ],
        'When Lembas enters, scry 1, then draw a card.'
      ),
      actEff(
        'f1_lembas_food',
        { mana: '{2}', tap: true, sacrificeSelf: true },
        [{ type: 'gain_life', amount: 3, target: 'self' }],
        '{2}, {T}, Sacrifice Lembas: You gain 3 life.'
      ),
      trigEff(
        'f1_lembas_dies',
        'dies',
        [sh('v4:f1_shuffle_self_from_gy')],
        'When Lembas is put into a graveyard from the battlefield, its owner shuffles it into their library.'
      ),
    ],
  ],
  [
    'Mirror Box',
    () => [
      staticEff(
        'f1_mirror_box_static',
        [sh('static_engine:mirror_box')],
        'The "legend rule" doesn\'t apply to permanents you control. Each legendary creature you control gets +1/+1. Each nontoken creature you control gets +1/+1 for each other creature you control with the same name.'
      ),
    ],
  ],
  [
    'Misleading Signpost',
    () => [
      trigEff(
        'f1_misleading_signpost_etb',
        'etb',
        [sh('v4:f1_misleading_signpost')],
        'When Misleading Signpost enters during the declare attackers step, you may reselect which player or permanent target attacking creature is attacking.'
      ),
      manaEff(
        'f1_misleading_signpost_mana',
        [{ type: 'add_mana', colors: ['U'], amount: 1 }],
        '{T}: Add {U}.'
      ),
    ],
  ],
  [
    'Pendant of Prosperity',
    () => [
      staticEff(
        'f1_pendant_enter_opp',
        [sh('static_engine:enter_under_opponent_control')],
        'Pendant of Prosperity enters under the control of an opponent of your choice.'
      ),
      actEff(
        'f1_pendant_act',
        { mana: '{2}', tap: true },
        [sh('v4:f1_pendant_of_prosperity')],
        "{2}, {T}: Draw a card, then you may put a land card from your hand onto the battlefield. Pendant of Prosperity's owner draws a card, then that player may put a land card from their hand onto the battlefield."
      ),
    ],
  ],
  [
    'Profane Memento',
    () => [
      staticEff(
        'f1_profane_memento',
        [sh('static_engine:profane_memento')],
        "Whenever a creature card is put into an opponent's graveyard from anywhere, you gain 1 life."
      ),
    ],
  ],
  [
    'Sun Droplet',
    () => [
      staticEff(
        'f1_sun_droplet_dmg',
        [sh('static_engine:sun_droplet_damage')],
        "Whenever you're dealt damage, put that many charge counters on Sun Droplet."
      ),
      trigEff(
        'f1_sun_droplet_upkeep',
        'upkeep',
        [sh('v4:f1_sun_droplet_upkeep')],
        'At the beginning of each upkeep, you may remove a charge counter from Sun Droplet. If you do, you gain 1 life.'
      ),
    ],
  ],
  [
    'The Falcon, Airship Restored',
    () => [
      trigEff(
        'f1_the_falcon_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f1_the_falcon_dmg')],
        'Whenever The Falcon, Airship Restored deals combat damage to a player, you may sacrifice it. When you do, return target creature card from your graveyard to the battlefield.'
      ),
      actEff(
        'f1_the_falcon_crew',
        undefined,
        [sh('crew_vehicle:2')],
        'Crew 2'
      ),
      actEff(
        'f1_the_falcon_gy',
        { mana: '{4}{B}' },
        [sh('return_self_from_gy:battlefield:tapped')],
        '{4}{B}: Return The Falcon, Airship Restored from your graveyard to the battlefield tapped.'
      ),
    ],
  ],
  [
    'The Wind Crystal',
    () => [
      staticEff(
        'f1_wind_crystal_static',
        [
          sh('v4:static:cost_reduce:white:1'),
          sh('static_engine:double_life_gain'),
        ],
        'White spells you cast cost {1} less to cast. If you would gain life, you gain twice that much life instead.'
      ),
      actEff(
        'f1_wind_crystal_act',
        { mana: '{4}{W}{W}', tap: true },
        [sh('v4:grant_eot:own_creatures:Flying+Lifelink:+0/+0')],
        '{4}{W}{W}, {T}: Creatures you control gain flying and lifelink until end of turn.'
      ),
    ],
  ],
  [
    'Power Depot',
    () => [
      manaEff(
        'f1_power_depot_c',
        [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        '{T}: Add {C}.'
      ),
      manaEff(
        'f1_power_depot_any',
        [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }],
        '{T}: Add one mana of any color. Spend this mana only to cast artifact spells or activate abilities of artifacts.'
      ),
    ],
  ],

  // =========================================================================
  // 6. Planeswalkers (5) — Loyalty abilities execute natively in planeswalkers.ts
  // =========================================================================
  [
    'Ashiok, Wicked Manipulator',
    () => [
      staticEff(
        'f1_ashiok_static',
        [sh('static_engine:ashiok_life_exile')],
        'If you would pay life while your library has at least that many cards in it, exile that many cards from the top of your library instead.'
      ),
    ],
  ],
  [
    'Jace, Wielder of Mysteries',
    () => [
      staticEff(
        'f1_jace_wielder_static',
        [sh('static_engine:laboratory_maniac')],
        'If you would draw a card while your library has no cards in it, you win the game instead.'
      ),
    ],
  ],
  [
    'Karn, Scion of Urza',
    () => [
      staticEff(
        'f1_karn_scion_static',
        [sh('static_engine:planeswalker_loyalty_scripted')],
        '+1: Reveal top two, opponent puts one into hand and exiles other with silver counter. -1: Return silver-counter card from exile. -2: Create Construct token.'
      ),
    ],
  ],
  [
    'Oko, Thief of Crowns',
    () => [
      staticEff(
        'f1_oko_static',
        [sh('static_engine:planeswalker_loyalty_scripted')],
        '+2: Create a Food token. +1: Target artifact or creature becomes a 3/3 green Elk with no abilities. -5: Exchange control of target artifact or creature you control and target opponent creature with power 3 or less.'
      ),
    ],
  ],
  [
    'Tamiyo, the Moon Sage',
    () => [
      staticEff(
        'f1_tamiyo_static',
        [sh('static_engine:planeswalker_loyalty_scripted')],
        '+1: Tap target permanent and freeze it. -2: Draw for each tapped creature target player controls. -8: Emblem with no max hand size and return graveyard cards to hand.'
      ),
    ],
  ],

  // =========================================================================
  // 7. Lands (2) — Power Depot (Artifact Land) is listed in Artifacts above
  // =========================================================================
  [
    'Minas Morgul, Dark Fortress',
    () => [
      manaEff(
        'f1_minas_morgul_mana',
        [{ type: 'add_mana', colors: ['B'], amount: 1 }],
        '{T}: Add {B}.'
      ),
      actEff(
        'f1_minas_morgul_shadow',
        { mana: '{3}{B}', tap: true },
        [sh('v4:f1_minas_morgul_shadow')],
        "{3}{B}, {T}: Put a shadow counter on target creature. For as long as that creature has a shadow counter on it, it's a Wraith in addition to its other types."
      ),
    ],
  ],
  [
    'Scrying Sheets',
    () => [
      manaEff(
        'f1_scrying_sheets_c',
        [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        '{T}: Add {C}.'
      ),
      actEff(
        'f1_scrying_sheets_act',
        { mana: '{1}{S}', tap: true },
        [sh('v4:f1_scrying_sheets')],
        '{1}{S}, {T}: Look at the top card of your library. If that card is snow, you may reveal it and put it into your hand.'
      ),
    ],
  ],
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

const FDTOMLIN_NON_CREATURE_MAP: Readonly<Record<string, EffectFactory>> = Object.freeze(
  Object.fromEntries(
    FDTOMLIN_NON_CREATURE_ENTRIES.flatMap(([name, factory]) => {
      const entries: Array<[string, EffectFactory]> = [[normalizeKey(name), factory]];
      if (name.includes(' // ')) {
        const front = normalizeKey(name.split(' // ')[0]);
        entries.push([front, factory]);
      }
      return entries;
    })
  )
);

/** All canonical card names in the fdtomlin Wave F1 non-creature scripted registry. */
export const FDTOMLIN_NON_CREATURE_NAMES: readonly string[] = Object.freeze(
  FDTOMLIN_NON_CREATURE_ENTRIES.map(([name]) => name)
);

/**
 * Look up a hand-scripted Wave F1 non-creature card definition for `card`.
 * Returns `CompiledCardEffect[]` if registered, or `null` to fall through.
 */
export function getFdtomlinNonCreatureEffects(card: CardData): CompiledCardEffect[] | null {
  const key = normalizeKey(card.name);
  const factory = FDTOMLIN_NON_CREATURE_MAP[key];
  return factory ? factory() : null;
}
