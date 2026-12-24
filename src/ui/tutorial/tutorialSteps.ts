export type TutorialTourId = 'shell' | 'table';

export type TutorialStepIcon =
  | 'play'
  | 'layers'
  | 'flask'
  | 'settings'
  | 'chart'
  | 'help'
  | 'priority'
  | 'hand'
  | 'swords'
  | 'eye'
  | 'panel'
  | 'wrench'
  | 'keyboard';

export interface TutorialBullet {
  label?: string;
  text: string;
}

export interface TutorialStep {
  id: string;
  tourId: TutorialTourId;
  title: string;
  subtitle: string;
  icon: TutorialStepIcon;
  /** Ordered CSS selectors used to locate a live DOM target for the spotlight ring. */
  targetSelectors?: string[];
  /** Preferred side for the floating pop-up card relative to the spotlighted element. */
  preferredPlacement?: 'bottom' | 'top' | 'left' | 'right' | 'center';
  /** Short, scannable how-to bullets (assumes the reader already knows MTG rules). */
  bullets: TutorialBullet[];
  /** Optional quick tip or hotkey callout shown beneath the bullets. */
  tip?: string;
}

export interface TutorialTourMeta {
  id: TutorialTourId;
  label: string;
  shortLabel: string;
  welcomeTitle: string;
  welcomeDescription: string;
  steps: TutorialStep[];
}

export const SHELL_TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'shell-welcome',
    tourId: 'shell',
    title: 'Welcome & Quick Launch',
    subtitle: 'Jump straight into a Commander table from Play / Lobby.',
    icon: 'play',
    targetSelectors: ['[data-tutorial-target="nav-lobby"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Solo Goldfish',
        text: 'Practice opening hands, ramp curves, and turn sequencing by yourself.',
      },
      {
        label: '4P Bot Pod',
        text: 'Launch an instant 4-player game against 3 local AI bots.',
      },
      {
        label: 'Private Pod Rooms',
        text: 'Create a room and share its 6-character code, or join an active room.',
      },
      {
        label: 'Rules Mode',
        text: 'Pick Auto Rules (engine tracks phases & triggers) or Full Manual (tabletop freedom).',
      },
    ],
    tip: 'Starter decks are preloaded — you can launch Solo Goldfish right away.',
  },
  {
    id: 'shell-decks',
    tourId: 'shell',
    title: 'Importing & Organizing Decks',
    subtitle: 'Bring your Archidekt Commander decks into the Decks tab.',
    icon: 'layers',
    targetSelectors: ['[data-tutorial-target="nav-decks"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Archidekt Import',
        text: 'Click Import from Archidekt and paste a deck URL/ID or text export — custom categories stay intact.',
      },
      {
        label: 'Art & Printing Picker',
        text: 'Swap any card to your favorite set art or promo printing right in the deckbuilder.',
      },
      {
        label: 'Private vs. Public Sharing',
        text: 'Keep lists Private or toggle Public so friends can browse and copy your deck.',
      },
    ],
    tip: 'Deck legality notices are soft warnings — WIP or house-rule decks stay playable.',
  },
  {
    id: 'shell-sandbox',
    tourId: 'shell',
    title: 'Practicing Cards in Test Lab',
    subtitle: 'Test weird interactions or combo lines in a local sandbox.',
    icon: 'flask',
    targetSelectors: ['[data-tutorial-target="nav-sandbox"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Spawn Any Card',
        text: 'Search live Scryfall cards and drop them onto your board or an opponent’s board.',
      },
      {
        label: 'Switch Control Seats',
        text: 'Jump between seats mid-game to test triggers, stack responses, and combat from both sides.',
      },
      {
        label: 'Zero Stats Impact',
        text: 'Test Lab runs 100% locally and never records to Pod Stats.',
      },
    ],
    tip: 'Use "+10 Mana" and "Reset Scenario" in the Test Lab bar to repeat lines quickly.',
  },
  {
    id: 'shell-settings',
    tourId: 'shell',
    title: 'Visual & Table Settings',
    subtitle: 'Customize cards, table layout, theme, and VFX from the gear button.',
    icon: 'settings',
    targetSelectors: ['button[title="Visual & Tabletop Settings"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Card Style',
        text: 'Switch between Full Card frames and compact Arena Art Tiles.',
      },
      {
        label: 'Tabletop View',
        text: 'Choose 3D Focus, Flat Focus, 4-Player Full Quad, or 3D Tilted Quad.',
      },
      {
        label: 'Themes & Animations',
        text: 'Toggle Obsidian Matte or Rustic Wood table themes, Playmat Tint, and VFX.',
      },
    ],
    tip: 'Your display settings save automatically and can also be changed mid-game.',
  },
  {
    id: 'shell-stats',
    tourId: 'shell',
    title: 'Pod Stats & Match History',
    subtitle: 'Review your friend group’s Commander history in Pod Stats.',
    icon: 'chart',
    targetSelectors: ['[data-tutorial-target="nav-stats"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Player Leaderboard',
        text: 'Track pod winrates, average placement, and recent match results.',
      },
      {
        label: 'Best Commanders',
        text: 'See which commanders win most often across your group.',
      },
      {
        label: 'Most-Played & Most-Cast',
        text: 'Toggle between decklist staples and cards actually cast in games, plus expandable match logs.',
      },
    ],
  },
  {
    id: 'shell-ready',
    tourId: 'shell',
    title: 'Ready to Play (+ Table Guide)',
    subtitle: 'Open this walkthrough — or the in-game controls tour — anytime.',
    icon: 'help',
    targetSelectors: ['[data-tutorial-target="shell-guide-btn"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Reopen Anytime',
        text: 'Click ? Guide in the top header whenever you want to revisit this overview.',
      },
      {
        label: 'In-Game Controls Tour',
        text: 'Once seated at a game table, click ? Guide in the top bar for a 7-step spotlight tour of priority, casting, combat, and Assist.',
      },
      {
        label: 'Preview Now',
        text: 'You can also switch to the Table Controls tab at the top of this pop-up right now.',
      },
    ],
    tip: 'Keyboard shortcuts inside this guide: ← / → to step, Esc to close.',
  },
];

export const TABLE_TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'table-priority',
    tourId: 'table',
    title: 'Priority & Advancing Steps',
    subtitle: 'The #1 control to watch: the green "Your Priority" pill & blue phase button.',
    icon: 'priority',
    targetSelectors: [
      '[data-tutorial-target="table-priority-controls"]',
      'nav[aria-label="Turn Phases"]',
    ],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Advance Phases',
        text: 'When "Your Priority" is green, click the blue button (To Main 1 / To Combat / To Blockers / Pass / Resolve) or press Space.',
      },
      {
        label: 'Auto-Pass',
        text: 'Toggle Auto to pass automatically when you have no instant-speed responses.',
      },
      {
        label: 'Hold Full Control',
        text: 'Toggle Hold to stop at every step and retain priority after casting your own spells.',
      },
    ],
    tip: 'Can’t play a land or sorcery yet? Press Space or click the blue phase button to reach Main 1.',
  },
  {
    id: 'table-play-cards',
    tourId: 'table',
    title: 'Playing Cards & Commander',
    subtitle: 'Click or drag cards from your Hand or Command Zone onto the table.',
    icon: 'hand',
    targetSelectors: ['section[aria-label="Mana Pool and Hand"]'],
    preferredPlacement: 'top',
    bullets: [
      {
        label: 'Click or Drag to Play',
        text: 'Click any highlighted card in Hand or Command Zone — or drag it onto the battlefield (or straight onto a target).',
      },
      {
        label: 'Mana & Lands',
        text: 'Click untapped lands/rocks to tap manually, or cast a spell directly to auto-tap.',
      },
      {
        label: 'Organize Your Board',
        text: 'Drag permanents between board trays (Creatures, Artifacts, Enchantments, Lands, or custom groups).',
      },
    ],
    tip: 'Clicking an unplayable card displays a quick hint explaining why (timing, stack, or mana).',
  },
  {
    id: 'table-combat',
    tourId: 'table',
    title: 'Combat Made Easy',
    subtitle: 'Pick attackers, assign defenders, and declare blockers right on the board.',
    icon: 'swords',
    targetSelectors: ['section[aria-label="Your Battlefield"]', '[data-layout-mode="quad"]'],
    preferredPlacement: 'center',
    bullets: [
      {
        label: 'Declare Attackers',
        text: 'Click creatures (or Attack All), click an opponent card/button (or drag a creature onto an opponent) to pick who they attack, click Confirm Attackers, then click To Blockers.',
      },
      {
        label: 'Declare Blockers',
        text: 'Click your blocking creature → click the incoming attacker → click Confirm Blockers.',
      },
    ],
    tip: 'Split attackers across multiple opponents by dragging individual creatures onto their seat.',
  },
  {
    id: 'table-opponents',
    tourId: 'table',
    title: 'Opponents & Board Inspection',
    subtitle: 'Zoom into any opponent’s board or browse graveyards and exile piles.',
    icon: 'eye',
    targetSelectors: ['section[aria-label="Opponents"]', '[data-layout-mode="quad"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Hover to Enlarge',
        text: 'Hover any opponent seat in Focus layout to pop up an enlarged, readable board overlay.',
      },
      {
        label: 'Pin or Inspect Full Board',
        text: 'Click Pin to keep an opponent enlarged, or Inspect to open their full-screen board modal.',
      },
      {
        label: 'Graveyard & Exile Piles',
        text: 'Click any player’s GY or Exile counter to inspect every card in that zone.',
      },
    ],
    tip: 'Want all 4 boards visible at once? Open Settings (gear) and switch to 4-Player Full Quad.',
  },
  {
    id: 'table-sidebar',
    tourId: 'table',
    title: 'Stack, Inspector & Resizable Sidebar',
    subtitle: 'Read Oracle text, track the LIFO stack, and drag dividers to resize panels.',
    icon: 'panel',
    targetSelectors: ['aside[aria-label="Stack, Card Inspector and Game Log"]'],
    preferredPlacement: 'left',
    bullets: [
      {
        label: 'LIFO Stack',
        text: 'Shows chain order (#1 · Resolves Next), highlights targets on hover, and flags manual items.',
      },
      {
        label: 'Card Inspector',
        text: 'Hover any card to read Oracle text, live P/T, and automation tier; click a card to pin it.',
      },
      {
        label: 'Resizable Dividers',
        text: 'Drag the sidebar edge or horizontal splitters to resize Stack, Inspector, and Game Log / Chat.',
      },
    ],
  },
  {
    id: 'table-assist',
    tourId: 'table',
    title: 'Tabletop Assist, Undo & Manual Mode',
    subtitle: 'Never get soft-locked — handle any card interaction or mistake manually.',
    icon: 'wrench',
    targetSelectors: ['button[title="Open Tabletop Assist manual controls"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Open Assist (Wrench)',
        text: 'Adjust life, poison, or commander damage, add counters, create tokens, or steal/move any card between zones.',
      },
      {
        label: 'Stack & Dice Helpers',
        text: 'Force-resolve or counter manual stack items, roll dice, or flip coins right from Assist.',
      },
      {
        label: 'Host-Approved Undo',
        text: 'Misclicked? Click Undo in the top bar to request a clean rollback from the room host.',
      },
    ],
    tip: 'Cards with a yellow Manual badge on the stack can be resolved anytime via Assist.',
  },
  {
    id: 'table-hotkeys',
    tourId: 'table',
    title: 'Quick Hotkeys & Replay Anytime',
    subtitle: 'Keep games snappy with shortcuts and reopen this tour whenever needed.',
    icon: 'keyboard',
    targetSelectors: ['[data-tutorial-target="table-guide-btn"]'],
    preferredPlacement: 'bottom',
    bullets: [
      {
        label: 'Space',
        text: 'Pass priority / advance to the next step (when no prompt or modal is open).',
      },
      {
        label: 'Esc',
        text: 'Cancel spell targeting, close modals or Assist, or dismiss this walkthrough.',
      },
      {
        label: '? Guide Button',
        text: 'Click ? Guide in the top bar anytime to replay this tour or jump straight to any step.',
      },
    ],
    tip: 'Use ← / → inside this pop-up to revisit any section.',
  },
];

export const TUTORIAL_TOURS: Record<TutorialTourId, TutorialTourMeta> = {
  shell: {
    id: 'shell',
    label: 'Website Overview',
    shortLabel: 'Website Overview',
    welcomeTitle: 'New to the site?',
    welcomeDescription:
      'Already know Magic? Take a 1-minute pop-up tour of launching pods, importing decks, and table settings.',
    steps: SHELL_TUTORIAL_STEPS,
  },
  table: {
    id: 'table',
    label: 'Table Controls',
    shortLabel: 'Table Controls',
    welcomeTitle: 'First time at the table?',
    welcomeDescription:
      'Take a 1-minute spotlight tour of priority, casting, combat, opponent inspection, and Tabletop Assist.',
    steps: TABLE_TUTORIAL_STEPS,
  },
};

export function getTourSteps(tourId: TutorialTourId): TutorialStep[] {
  return TUTORIAL_TOURS[tourId].steps;
}
