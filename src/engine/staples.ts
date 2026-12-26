import type { CardData, CompiledCardEffect, ManaColor } from '@/types';
import { getCommandersTop1000Effects } from './commandersTop1000';
import { getCommandersTop2000Effects } from './commandersTop2000';
import { FDTOMLIN_CREATURES_B } from './fdtomlinCreaturesB';
import { getFdtomlinNonCreatureEffects } from './fdtomlinNonCreatures';
import { getFdtomlinSpellsCreaturesAEffects } from './fdtomlinSpellsCreaturesA';
import { getExtraScriptedStapleEffects } from './staplesExtra';
import { getTop2000StapleEffects } from './staplesTop2000';
import { getTop500StapleEffects } from './staplesTop500';

/**
 * Hand-scripted exact Commander staples registry.
 * Keys are lowercase canonical card names.
 */

const SIGNET_COLORS: Record<string, [ManaColor, ManaColor]> = {
  'azorius signet': ['W', 'U'],
  'dimir signet': ['U', 'B'],
  'rakdos signet': ['B', 'R'],
  'gruul signet': ['R', 'G'],
  'selesnya signet': ['G', 'W'],
  'orzhov signet': ['W', 'B'],
  'izzet signet': ['U', 'R'],
  'golgari signet': ['B', 'G'],
  'boros signet': ['R', 'W'],
  'simic signet': ['G', 'U'],
};

const TALISMAN_COLORS: Record<string, [ManaColor, ManaColor]> = {
  'talisman of progress': ['W', 'U'],
  'talisman of dominance': ['U', 'B'],
  'talisman of indulgence': ['B', 'R'],
  'talisman of impulse': ['R', 'G'],
  'talisman of unity': ['G', 'W'],
  'talisman of hierarchy': ['W', 'B'],
  'talisman of creativity': ['U', 'R'],
  'talisman of resilience': ['B', 'G'],
  'talisman of conviction': ['R', 'W'],
  'talisman of curiosity': ['G', 'U'],
};

const BASIC_LAND_MANA: Record<string, ManaColor> = {
  plains: 'W',
  island: 'U',
  swamp: 'B',
  mountain: 'R',
  forest: 'G',
  wastes: 'C',
  'snow-covered plains': 'W',
  'snow-covered island': 'U',
  'snow-covered swamp': 'B',
  'snow-covered mountain': 'R',
  'snow-covered forest': 'G',
};

const SCRIPTED_STAPLES: Record<string, () => CompiledCardEffect[]> = {
  'sol ring': () => [
    {
      id: 'sol_ring_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['C'], amount: 2 }],
      description: '{T}: Add {C}{C}.',
      tier: 'scripted',
    },
  ],

  'arcane signet': () => [
    {
      id: 'arcane_signet_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      description: "{T}: Add one mana of any color in your commander's color identity.",
      tier: 'scripted',
    },
  ],

  'command tower': () => [
    {
      id: 'command_tower_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      description: "{T}: Add one mana of any color in your commander's color identity.",
      tier: 'scripted',
    },
  ],

  'chromatic lantern': () => [
    {
      id: 'chromatic_lantern_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      description: '{T}: Add one mana of any color.',
      tier: 'scripted',
    },
  ],

  'fellwar stone': () => [
    {
      id: 'fellwar_stone_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      description: '{T}: Add one mana of any color.',
      tier: 'scripted',
    },
  ],

  'mind stone': () => [
    {
      id: 'mind_stone_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
      description: '{T}: Add {C}.',
      tier: 'scripted',
    },
    {
      id: 'mind_stone_draw',
      timing: 'activated',
      activationCost: { mana: '{1}', tap: true, sacrificeSelf: true },
      actions: [{ type: 'draw', amount: 1, target: 'self' }],
      description: '{1}, {T}, Sacrifice Mind Stone: Draw a card.',
      tier: 'scripted',
    },
  ],

  'llanowar elves': () => [
    {
      id: 'llanowar_elves_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['G'], amount: 1 }],
      description: '{T}: Add {G}.',
      tier: 'scripted',
    },
  ],

  'birds of paradise': () => [
    {
      id: 'birds_of_paradise_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      description: '{T}: Add one mana of any color.',
      tier: 'scripted',
    },
  ],

  'reliquary tower': () => [
    {
      id: 'reliquary_tower_mana',
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
      description: '{T}: Add {C}. You have no maximum hand size.',
      tier: 'scripted',
    },
  ],

  'evolving wilds': () => [
    {
      id: 'evolving_wilds_fetch',
      timing: 'activated',
      activationCost: { tap: true, sacrificeSelf: true },
      actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
      description: '{T}, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  'terramorphic expanse': () => [
    {
      id: 'terramorphic_expanse_fetch',
      timing: 'activated',
      activationCost: { tap: true, sacrificeSelf: true },
      actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
      description: '{T}, Sacrifice Terramorphic Expanse: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  'swords to plowshares': () => [
    {
      id: 'swords_to_plowshares_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'swords_to_plowshares' }],
      description: 'Exile target creature. Its controller gains life equal to its power.',
      tier: 'scripted',
    },
  ],

  'path to exile': () => [
    {
      id: 'path_to_exile_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'path_to_exile' }],
      description:
        'Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  cultivate: () => [
    {
      id: 'cultivate_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'cultivate' }],
      description:
        'Search your library for up to two basic land cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
      tier: 'scripted',
    },
  ],

  "kodama's reach": () => [
    {
      id: 'kodamas_reach_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'cultivate' }],
      description:
        'Search your library for up to two basic land cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
      tier: 'scripted',
    },
  ],

  'rampant growth': () => [
    {
      id: 'rampant_growth_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
      description:
        'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  farseek: () => [
    {
      id: 'farseek_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'farseek' }],
      description:
        'Search your library for a Plains, Island, Swamp, or Mountain card, put it onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  counterspell: () => [
    {
      id: 'counterspell_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'counter_spell', target: 'target_spell' }],
      description: 'Counter target spell.',
      tier: 'scripted',
    },
  ],

  negate: () => [
    {
      id: 'negate_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'counter_spell', target: 'target_noncreature_spell' }],
      description: 'Counter target noncreature spell.',
      tier: 'scripted',
    },
  ],

  'beast within': () => [
    {
      id: 'beast_within_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'beast_within' }],
      description:
        'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
      tier: 'scripted',
    },
  ],

  'generous gift': () => [
    {
      id: 'generous_gift_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'generous_gift' }],
      description:
        'Destroy target permanent. Its controller creates a 3/3 white Elephant creature token.',
      tier: 'scripted',
    },
  ],

  'chaos warp': () => [
    {
      id: 'chaos_warp_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'chaos_warp' }],
      description:
        'The owner of target permanent shuffles it into their library, then reveals the top card of their library. If it is a permanent card, they put it onto the battlefield.',
      tier: 'scripted',
    },
  ],

  'wrath of god': () => [
    {
      id: 'wrath_of_god_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'destroy', target: 'all_creatures' }],
      description: "Destroy all creatures. They can't be regenerated.",
      tier: 'scripted',
    },
  ],

  'blasphemous act': () => [
    {
      id: 'blasphemous_act_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'deal_damage', amount: 13, target: 'each_creature' }],
      description: 'Blasphemous Act deals 13 damage to each creature.',
      tier: 'scripted',
    },
  ],

  'cyclonic rift': () => [
    {
      id: 'cyclonic_rift_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'cyclonic_rift' }],
      description:
        "Return target nonland permanent you don't control to its owner's hand (or each opponent's nonland permanent if overloaded).",
      tier: 'scripted',
    },
  ],

  'dark ritual': () => [
    {
      id: 'dark_ritual_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'add_mana', colors: ['B'], amount: 3 }],
      description: 'Add {B}{B}{B}.',
      tier: 'scripted',
    },
  ],

  'demonic tutor': () => [
    {
      id: 'demonic_tutor_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'search_library', filter: 'any', toZone: 'hand', reveal: false }],
      description: 'Search your library for a card, put that card into your hand, then shuffle.',
      tier: 'scripted',
    },
  ],

  brainstorm: () => [
    {
      id: 'brainstorm_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'brainstorm' }],
      description:
        'Draw three cards, then put two cards from your hand on top of your library in any order.',
      tier: 'scripted',
    },
  ],

  opt: () => [
    {
      id: 'opt_resolve',
      timing: 'spell_resolution',
      actions: [
        { type: 'scry', amount: 1 },
        { type: 'draw', amount: 1, target: 'self' },
      ],
      description: 'Scry 1, then draw a card.',
      tier: 'scripted',
    },
  ],

  'lightning greaves': () => [
    {
      id: 'lightning_greaves_static',
      timing: 'static',
      actions: [
        {
          type: 'static_anthem',
          powerMod: 0,
          toughnessMod: 0,
          keywords: ['Haste', 'Shroud'],
          scope: 'equipped_or_enchanted',
        },
      ],
      description: 'Equipped creature has haste and shroud.',
      tier: 'scripted',
    },
    {
      id: 'lightning_greaves_equip',
      timing: 'activated',
      activationCost: { mana: '{0}' },
      actions: [{ type: 'equip', cost: '{0}', keywords: ['Haste', 'Shroud'] }],
      description: 'Equip {0}',
      tier: 'scripted',
    },
  ],

  'swiftfoot boots': () => [
    {
      id: 'swiftfoot_boots_static',
      timing: 'static',
      actions: [
        {
          type: 'static_anthem',
          powerMod: 0,
          toughnessMod: 0,
          keywords: ['Hexproof', 'Haste'],
          scope: 'equipped_or_enchanted',
        },
      ],
      description: 'Equipped creature has hexproof and haste.',
      tier: 'scripted',
    },
    {
      id: 'swiftfoot_boots_equip',
      timing: 'activated',
      activationCost: { mana: '{1}' },
      actions: [{ type: 'equip', cost: '{1}', keywords: ['Hexproof', 'Haste'] }],
      description: 'Equip {1}',
      tier: 'scripted',
    },
  ],

  'rhystic study': () => [
    {
      id: 'rhystic_study_trigger',
      timing: 'triggered',
      trigger: 'cast_spell',
      actions: [{ type: 'scripted_handler', scriptId: 'rhystic_study' }],
      description: 'Whenever an opponent casts a spell, you may draw a card unless they pay {1}.',
      tier: 'scripted',
    },
  ],

  'smothering tithe': () => [
    {
      id: 'smothering_tithe_trigger',
      timing: 'triggered',
      trigger: 'draw_card',
      actions: [{ type: 'scripted_handler', scriptId: 'smothering_tithe' }],
      description: 'Whenever an opponent draws a card, create a Treasure token.',
      tier: 'scripted',
    },
  ],

  'eternal witness': () => [
    {
      id: 'eternal_witness_etb',
      timing: 'triggered',
      trigger: 'etb',
      actions: [{ type: 'scripted_handler', scriptId: 'eternal_witness' }],
      description:
        'When Eternal Witness enters the battlefield, you may return target card from your graveyard to your hand.',
      tier: 'scripted',
    },
  ],

  'sakura-tribe elder': () => [
    {
      id: 'sakura_tribe_elder_sac',
      timing: 'activated',
      activationCost: { sacrificeSelf: true },
      actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
      description:
        'Sacrifice Sakura-Tribe Elder: Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
  ],

  mulldrifter: () => [
    {
      id: 'mulldrifter_etb',
      timing: 'triggered',
      trigger: 'etb',
      actions: [{ type: 'draw', amount: 2, target: 'self' }],
      description: 'When Mulldrifter enters the battlefield, draw two cards.',
      tier: 'scripted',
    },
  ],

  'solemn simulacrum': () => [
    {
      id: 'solemn_simulacrum_etb',
      timing: 'triggered',
      trigger: 'etb',
      actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
      description:
        'When Solemn Simulacrum enters the battlefield, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      tier: 'scripted',
    },
    {
      id: 'solemn_simulacrum_dies',
      timing: 'triggered',
      trigger: 'dies',
      actions: [{ type: 'draw', amount: 1, target: 'self' }],
      description: 'When Solemn Simulacrum dies, you may draw a card.',
      tier: 'scripted',
    },
  ],

  'aurelia, the warleader': () => [
    {
      id: 'aurelia_attacks',
      timing: 'triggered',
      trigger: 'attacks',
      actions: [{ type: 'scripted_handler', scriptId: 'aurelia_attacks' }],
      description:
        'Whenever Aurelia, the Warleader attacks for the first time each turn, untap all creatures you control. After this phase, there is an additional combat phase.',
      tier: 'scripted',
    },
  ],

  'aesi, tyrant of gyre strait': () => [
    {
      id: 'aesi_extra_land',
      timing: 'static',
      actions: [{ type: 'extra_land_drop', amount: 1 }],
      description: 'You may play an additional land on each of your turns.',
      tier: 'scripted',
    },
    {
      id: 'aesi_landfall',
      timing: 'triggered',
      trigger: 'landfall',
      actions: [{ type: 'draw', amount: 1, target: 'self' }],
      description: 'Whenever a land enters the battlefield under your control, you may draw a card.',
      tier: 'scripted',
    },
  ],

  'meren of clan nel toth': () => [
    {
      id: 'meren_dies_trigger',
      timing: 'triggered',
      trigger: 'dies',
      actions: [{ type: 'scripted_handler', scriptId: 'meren_experience' }],
      description: 'Whenever another creature you control dies, you get an experience counter.',
      tier: 'scripted',
    },
    {
      id: 'meren_end_step',
      timing: 'triggered',
      trigger: 'end_step',
      actions: [{ type: 'scripted_handler', scriptId: 'meren_end_step' }],
      description:
        'At the beginning of your end step, return target creature card from your graveyard to the battlefield (or hand).',
      tier: 'scripted',
    },
  ],

  'niv-mizzet, parun': () => [
    {
      id: 'niv_mizzet_draw',
      timing: 'triggered',
      trigger: 'draw_card',
      actions: [{ type: 'scripted_handler', scriptId: 'niv_mizzet_ping' }],
      description: 'Whenever you draw a card, Niv-Mizzet, Parun deals 1 damage to any target.',
      tier: 'scripted',
    },
    {
      id: 'niv_mizzet_cast',
      timing: 'triggered',
      trigger: 'cast_spell',
      actions: [{ type: 'scripted_handler', scriptId: 'niv_mizzet_spell_draw' }],
      description: 'Whenever a player casts an instant or sorcery spell, you draw a card.',
      tier: 'scripted',
    },
  ],

  'control magic': () => [
    {
      id: 'control_magic_static',
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'control_magic' }],
      description: 'Enchant creature. You control enchanted creature.',
      tier: 'scripted',
    },
  ],

  'act of treason': () => [
    {
      id: 'act_of_treason_resolve',
      timing: 'spell_resolution',
      actions: [{ type: 'scripted_handler', scriptId: 'act_of_treason' }],
      description:
        'Gain control of target creature until end of turn. Untap that creature. It gains haste until end of turn.',
      tier: 'scripted',
    },
  ],

  'agent of treachery': () => [
    {
      id: 'agent_of_treachery_etb',
      timing: 'triggered',
      trigger: 'etb',
      actions: [{ type: 'scripted_handler', scriptId: 'agent_of_treachery' }],
      description: 'When Agent of Treachery enters the battlefield, gain control of target permanent.',
      tier: 'scripted',
    },
  ],
  ...FDTOMLIN_CREATURES_B,
};

/**
 * Look up a hand-scripted Commander staple definition for `card`.
 * Returns `CompiledCardEffect[]` if scripted, or `null` to fall through to the Oracle compiler.
 */
export function getScriptedStapleEffects(card: CardData): CompiledCardEffect[] | null {
  let lower = card.name.trim().replace(/[’‘]/g, "'").toLowerCase();
  if (lower.includes(' // ')) {
    const parts = lower.split(' // ');
    if (parts.length === 2 && parts[0].trim() === parts[1].trim()) {
      lower = parts[0].trim();
    }
  }

  if (SCRIPTED_STAPLES[lower]) {
    return SCRIPTED_STAPLES[lower]();
  }

  if (BASIC_LAND_MANA[lower]) {
    const color = BASIC_LAND_MANA[lower];
    return [
      {
        id: `basic_land_${lower}`,
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: [color], amount: 1 }],
        description: `{T}: Add {${color}}.`,
        tier: 'scripted',
      },
    ];
  }

  if (SIGNET_COLORS[lower]) {
    const [c1, c2] = SIGNET_COLORS[lower];
    return [
      {
        id: `signet_${lower.replace(/\s+/g, '_')}`,
        timing: 'mana_ability',
        activationCost: { mana: '{1}', tap: true },
        actions: [{ type: 'add_mana', colors: [c1, c2], amount: 2 }],
        description: `{1}, {T}: Add {${c1}}{${c2}}.`,
        tier: 'scripted',
      },
    ];
  }

  if (TALISMAN_COLORS[lower]) {
    const [c1, c2] = TALISMAN_COLORS[lower];
    return [
      {
        id: `talisman_${lower.replace(/\s+/g, '_')}_c`,
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C', c1, c2], amount: 1 }],
        description: `{T}: Add {C}, {${c1}}, or {${c2}}.`,
        tier: 'scripted',
      },
    ];
  }

  // Fallback to Wave F1 non-creatures, Wave F2 spells & creatures A-L, expanded EDHREC staples & Top-2,100 Commanders registries
  return (
    getFdtomlinNonCreatureEffects(card) ??
    getFdtomlinSpellsCreaturesAEffects(card) ??
    getExtraScriptedStapleEffects(card) ??
    getTop500StapleEffects(card) ??
    getTop2000StapleEffects(card) ??
    getCommandersTop1000Effects(card) ??
    getCommandersTop2000Effects(card)
  );
}

/** List all explicitly scripted staple card names. */
export function getScriptedStapleNames(): string[] {
  return [
    ...Object.keys(SCRIPTED_STAPLES),
    ...Object.keys(SIGNET_COLORS),
    ...Object.keys(TALISMAN_COLORS),
    ...Object.keys(BASIC_LAND_MANA),
  ];
}
