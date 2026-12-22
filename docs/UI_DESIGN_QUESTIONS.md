# UI & UX Design Questionnaire — BH-mtg

Welcome! This questionnaire is here to help define the visual identity and user experience of **BH-mtg**, our private Magic: The Gathering Commander web app for 5–10 friends.

> **Important Context:** The Hearthstone-like aesthetic mentioned in the original brainstorm (`MTG.md`) has been **dropped**. The visual direction is completely yours to shape! The v1 starter UI is deliberately clean, neutral, dark, and token-driven (`src/styles/tokens.css` + `src/ui/`) so you can restyle or reimagine it without fighting baked-in visual chrome or touching game rules.

### How to Use This Document
Pick whichever workflow feels best to you:
1. **Direct Markdown / GitHub PR:** Check boxes (`[x]`), write notes in the `> **Decision / Notes:**` blocks, paste Figma/moodboard links, and open a PR.
2. **Interactive Antigravity Session (`/grill-me`):** Clone the repo, run `npm.cmd run dev` (works out of the box in **Local Dev Mode** with sample decks & AI bots—no Firebase setup required), and ask Antigravity to interview you through `docs/UI_DESIGN_QUESTIONS.md` and save your answers here before prototyping in `src/styles/tokens.css` and `src/ui/`.

Skip anything you're undecided on—partial answers and visual references are super helpful!

---

## 1. Visual Identity, Mood & Theme

What should the app *feel* like when friends open it on game night?

### 1.1 Overall Aesthetic Direction
- [ ] **Modern Dark Tabletop Utility** — Clean slate/obsidian surfaces, crisp hairline borders, high legibility, card art provides all the color and fantasy.
- [ ] **Arcane Editorial / Grimoire** — Rich dark ink/charcoal, subtle gold/brass accents, refined serif display headings paired with crisp modern UI controls.
- [ ] **Broadcast / Competitive Minimal** — High-contrast esports-style overlays, razor-sharp badges, compact stat strips, ultra-scannable board states.
- [ ] **Tactile Playmat / Table Feel** — Subtle felt/matte texture, soft elevation shadows, customizable per-player playmat accent colors.
- [ ] **Other / Hybrid** (describe below or link moodboard/references).

### 1.2 Color Mode & Palette
- [ ] Dark-mode only (optimized for long evening Commander sessions)
- [ ] Dark-first default with an optional Light mode toggle
- [ ] User-selectable theme presets (e.g., Slate Dark, Warm Parchment Light, Midnight Felt)

### 1.3 WUBRG Mana & Accent Styling
How should White / Blue / Black / Red / Green / Colorless (`--mana-w/u/b/r/g/c`) feel across mana pips, deck charts, and mana pools?
- [ ] **Classic MTG Palette** (warm ivory W, cerulean U, smoky charcoal/violet B, crimson R, forest G, cool steel C)
- [ ] **Muted / Modern UI Palette** (desaturated tones that sit harmoniously on dark surfaces without visual glare)
- [ ] **High-Contrast Jewel Tones** (vibrant & instant to read at small sizes)

### 1.4 Typography Pairing
- **UI Body / Labels (`--font-sans`):** e.g., Inter, Plus Jakarta Sans, Geist, Instrument Sans
- **Life Totals / P/T / Mana Costs / Stats (`--font-mono` with tabular numbers):** e.g., JetBrains Mono, Geist Mono, IBM Plex Mono
- **Optional Display Font (headers, commander banners, victory screen):** e.g., Cinzel, Fraunces, Newsreader, or stick strictly to clean sans?

> **Decision / Notes (Mood, Palette, Typography, Inspiration Links):**
> _Add your thoughts, Figma links, or visual references here..._

---

## 2. Battlefield Card Presentation & Power/Toughness Tracking

Commander boards get huge (15–40+ permanents per player). Clarity here makes or breaks the game.

### 2.1 Default Card Representation on the Battlefield
- [ ] **Compact Art Tiles** (cropped art frame with name bar, status badges, and bold P/T pill — maximizes board density like MTG Arena)
- [ ] **Full Card Frames** (classic vertical MTG card art thumbnails — immediately familiar to paper players)
- [ ] **Adaptive Density Toggle** (default compact tiles, with a quick toggle or auto-compact when a board exceeds ~12 permanents)

### 2.2 Power / Toughness (P/T) Tracker Visual Cues
Cards can have base P/T, permanent buffs/counters (`+1/+1`), temporary pump (`+3/+3 until end of turn`), debuffs, and marked combat/spell damage.
- **Badge Placement:**
  - [ ] Floating bottom-right pill on the card tile (classic MTG spot)
  - [ ] Dedicated footer bar across the bottom of the tile (shows P/T + keywords + counters cleanly)
- **Visual State Distinction:**
  - [ ] Color-coded numbers using `--status-buff` (buffed, e.g., emerald/cyan) and `--status-damage` (reduced toughness or damage marked, e.g., coral/red) + subtle tooltip breakdown (`Base 2/2 + 2 (+1/+1 counters) - 1 damage`)
  - [ ] Show remaining toughness directly (`4/2` in red when a `4/4` has 2 damage marked) vs showing a separate red damage pip (`4/4` with `-2` badge)
  - [ ] Other preference?

### 2.3 Tapped State Presentation
- [ ] **Subtle Tilt (15°–30°) + Dimmed Overlay** — Saves vertical space in 4-player layouts while remaining unmistakable
- [ ] **Classic 90° Rotation** — True to paper Magic (needs slightly wider horizontal lane padding)
- [ ] **Dimmed + Corner Tap Icon Badge (No Rotation)** — Strict grid alignment for dense boards

### 2.4 Counters, Attachments & Special Indicators
- **Counters (`+1/+1`, `-1/-1`, Loyalty, Charge, Stun, Custom):**
  - [ ] Compact pill chips on the card corner (e.g., `+3/+3`, `★4`)
  - [ ] Icon + count badges stacked along top/left edge
- **Auras & Equipment (`attachedTo`):**
  - [ ] Tucked/peeking underneath the equipped/enchanted permanent (paper style)
  - [ ] Compact attached pill on the host card + hover highlights both cards
- **Commander Indicator:**
  - [ ] Gold crown badge + subtle accent border on battlefield & command zone
  - [ ] Distinct banner/glow + always-visible commander tax badge (`+2`, `+4`) in command zone
- **Automation Tier Indicator (`scripted` / `compiled` / `partial` / `manual`):**
  - [ ] Hidden during normal view; shown only inside card inspector tooltip so the board stays clean
  - [ ] Subtle corner dot/badge on `partial` and `manual` cards so players know right away when Tabletop Assist may be helpful

### 2.5 Card Inspection & Double-Faced Cards (DFCs)
- [ ] **Floating Hover Zoom** (instant large crisp Scryfall preview near cursor or fixed corner)
- [ ] **Pinned Right/Left Inspector Panel** (shows full card art, oracle text, current modifiers/counters, automation tier, and a **Flip Face** button for DFCs)
- [ ] **Both** (quick hover preview + click/right-click to pin in inspector)

> **Decision / Notes (Card Tiles, P/T, Tapped State, Inspector):**
> _Add your thoughts here..._

---

## 3. 4-Player (2–6 Player) Commander Table Layout & Zone Grouping

Our default match is a **4-player Commander pod**, with support for **Solo Goldfish (1p)** and **2–6 player pods**.

### 3.1 Multi-Player Table Topology (4 Players Default)
- [ ] **Focus-Seat Layout** — Your battlefield occupies the bottom ~45–55% of the viewport; the 3 opponents sit across the top row, and clicking any opponent expands/spotlights their board.
- [ ] **2×2 Quadrant Grid** — All 4 players get roughly equal quadrants (your seat anchored bottom-left or bottom-right, slightly taller for hand dock).
- [ ] **Active-Turn Spotlight** — Your board + whoever is currently taking their turn (or acting on the stack) get expanded space; inactive opponents compress cleanly.
- **How should 2p, 3p, 5p, and 6p scale?** (e.g., 2p split top/bottom; 5p–6p switches opponent strip to 2 compact rows or horizontally scrollable cards with click-to-focus).

### 3.2 Opponent Summary & Compression
Even when an opponent's battlefield is compact, what stats MUST remain legible at a glance?
- [ ] Life total (prominent)
- [ ] Commander damage taken matrix (compact per-commander badges, warning color at 15+ / 21 lethal)
- [ ] Poison counters (show only when > 0, or always?)
- [ ] Hand count + Library count + Untapped mana/land summary ("open mana")
- [ ] Active turn / Priority halo around the player currently holding priority

### 3.3 Battlefield Zone Grouping & Stacking
- **Default Lanes per Player Board:**
  - [ ] 3-lane layout: **Creatures / Planeswalkers** (front) | **Artifacts & Enchantments** (mid/side) | **Lands** (back)
  - [ ] 2-lane layout: **Non-Land Permanents** (front, grouped by type) | **Lands** (back)
  - [ ] Flexible **Custom Piles / Groups** (`SET_CUSTOM_GROUP`) — players can drag/assign cards into custom stacks (e.g., "Mana Rocks", "Combo Pieces", "Tokens")
- **Stacking Identical Cards:**
  - [ ] Auto-stack identical untapped/tapped basic lands & identical tokens (`Forest ×4`, `1/1 Soldier ×6`) with click-to-expand
  - [ ] Keep all permanents fanned slightly so every individual card is directly clickable

### 3.4 Secondary Zones (Command Zone, Library, Graveyard, Exile) & Hand Dock
- **Secondary Zone Placement:**
  - [ ] Vertical mini-dock on the right/left edge of each player's mat showing card counts + top graveyard art + commander card(s), clicking opens a clean searchable modal/drawer.
  - [ ] Bottom-corner compact pills per player seat.
- **Your Hand Dock:**
  - [ ] Flat horizontal card strip at bottom edge (hover lifts card slightly, castable cards glow subtly when you have priority)
  - [ ] Subtle fanned arc (classic card-game feel, straightens on hover)
  - [ ] Collapsible dock (can tuck away slightly while inspecting large opponent boards)

> **Decision / Notes (Table Layout, Grouping, Zones, Hand Dock):**
> _Add your thoughts here..._

---

## 4. Stack, Priority, Combat Arrows & Tabletop Assist UX

### 4.1 The Stack
- [ ] **Pop-in Overlay Rail (Right or Center-Right)** — Appears smoothly only when the stack has items (LIFO order, top item clearly marked "Resolves Next"), keeping the table uncluttered during quiet turns.
- [ ] **Always-Visible Side Rail** — Shares space with the Card Inspector / Game Log tabs so layout never shifts.
- **Targeting Visualization:**
  - [ ] Hovering a stack item draws a clean SVG arrow/highlight to its target permanent(s) or player(s)
  - [ ] Persistent target arrows while the stack is non-empty

### 4.2 Phase/Step Bar & Priority Controls
- **Placement:** Top slim bar vs horizontal divider strip right above your hand/battlefield?
- **Primary Action Button:** Large clear contextual button (`Pass Priority`, `Next Phase`, `Declare Attackers`, `Resolve`, `End Turn`) with visible keyboard shortcut hint (e.g., `Space`).
- **Priority Toggles:** Where should `Auto-Pass` (yield through turn) and `Hold Full Control` sit so players don't misclick them?
- **Turn/Priority Spotlight:** How obvious should it be when *you* have priority and the table is waiting on you? (e.g., subtle glowing border along the bottom bar, pulsing badge, optional soft sound cue).

### 4.3 Combat Visualization
- [ ] **Curved SVG Attack & Block Arrows** drawn cleanly from attackers to defending players/planeswalkers and from blockers to attackers.
- [ ] **Compact Combat Strip / Badges** (e.g., red sword badge naming the defended player + paired blocker indicators) — avoids arrow spaghetti on messy 4-player tables!
- [ ] **Hybrid** — Show badges by default, draw crisp SVG arrows on hover or during Declare Attackers / Declare Blockers steps.

### 4.4 Pending Choices (London Mulligan, Scry, Tutor, Modal Spells, Undo Approval)
- **Important Ergonomic Question:** When a player is choosing Scry order, picking a Tutor target, deciding a London Mulligan, or approving a friend's Undo request, they often need to **see the battlefield behind the dialog**.
  - [ ] Non-blocking floating card/sheet with a quick "Peek Board" button (temporarily fades modal to 10% opacity)
  - [ ] Docked bottom/side panel that never obscures the battlefield

### 4.5 Tabletop Assist (Manual Fallback Controls)
Tabletop Assist lets friends handle edge-case cards gracefully (adjust life/poison/commander damage, draw/mill, move cards between zones, tap/untap, add any counter, edit P/T, spawn tokens, shuffle, resolve top of stack, request Undo).
- **Discoverability vs Cleanliness:**
  - [ ] **Right-click context menu** on any card/zone for card-level actions + a compact collapsible **Tabletop Assist** drawer button in the toolbar for global actions (Create Token, Request Undo, Force Resolve Stack, Shuffle).
  - [ ] **Contextual Nudge:** Whenever a `partial` or `manual` card is cast/resolves, display a small non-intrusive toast/pill ("Manual assist available") with quick-action buttons.
  - [ ] **Always-Visible Compact Pill Strip** for life/poison/commander-damage steppers (`-1` / `+1`) on your HUD.

> **Decision / Notes (Stack, Priority, Combat, Tabletop Assist):**
> _Add your thoughts here..._

---

## 5. Archidekt-Style Deckbuilder Layout

### 5.1 Primary Deck View
- [ ] **Multi-Column Category Columns (Archidekt Classic)** — Custom categories (`Ramp`, `Card Draw`, `Removal`, `Wincons`, etc.) arranged as stacked card-list columns with hover preview.
- [ ] **View Switcher:** Let players toggle between **Category Columns**, **Visual Card Grid**, and **Compact Text Table**.
- **Group-By Controls:** Quick segmented control for `Category` | `Type` | `CMC` | `Color`.

### 5.2 Scryfall Search & Quick-Add
- [ ] **Top Sticky Omnibar** with live autocomplete dropdown (shows card art thumbnail, mana cost, type, `+ Add`, `Set Commander` buttons).
- [ ] **Slide-Out Search Drawer** with richer filters (color identity auto-filtered to commander, type line, mana value, oracle text keywords) so you can drag/click multiple cards into categories rapidly.

### 5.3 Archidekt Import Flow
- Modal or dedicated drawer supporting **two tabs**:
  1. **Import by Archidekt URL** (paste deck URL, preview parsed commander + custom categories)
  2. **Import by Text Export** (paste Archidekt text list preserving `[Category]` tags — works everywhere)

### 5.4 Analytics & Soft Commander Legality Warnings
- **Deck Health Strip (collapsible header or right rail):**
  - Mana curve bar chart (0–7+ CMC)
  - Color pip distribution bar (WUBRG)
  - Card count (`100 / 100`), Land count, Average CMC
- **Soft Legality Warnings:**
  - [ ] Amber collapsible banner at the top of the deckbuilder (lists warnings like color identity mismatch, duplicate cards, <100 cards, Partner/Background status) with an explicit note: *"Warnings won't block you from playing with your pod."*

> **Decision / Notes (Deckbuilder Layout, Search, Analytics):**
> _Add your thoughts here..._

---

## 6. Auth Gate, Lobby & Pod Stats Dashboard Aesthetics

### 6.1 Auth Gate & Local Dev Banner
- **Production Auth Screen:** Clean centered card for our private pod ("Sign in with Google — Whitelisted Pod Members Only") + polite "Access Restricted" state if a non-whitelisted email signs in.
- **Local Dev Mode Indicator:** Subtle pill in the corner/navbar (`Local Dev Mode`) so contributors always know they're using local storage instead of live Firebase.

### 6.2 Lobby & Game Setup
- Clean workspace showing:
  - **Quick Launch Cards:** `Create Multiplayer Pod`, `Solo Goldfish`, `Play vs AI Bots`
  - **Active Rooms List:** Open rooms with seat count (`2/4`), host name, status badge, and one-click Join.
  - **Room Waiting Room:** 2–6 seat cards (assign Human or AI Bot, pick Deck with commander preview art, toggle Starting Life 40 / Free First Mulligan / Host-Approved Undo, Ready check).

### 6.3 Pod Stats Dashboard
- **Top Summary KPIs:** Total Pod Games, Your Winrate, Active Players, Most Winning Commander.
- **Leaderboard & Player Profiles:** Winrate, games played, average finish placement.
- **Best Commanders Showcase:** Horizontal/grid cards using cropped Scryfall commander art banners with winrate & games played badges.
- **Most Played Cards:** Ranked list with a clean segmented toggle between **In Decklists** vs **Most Cast In Games**.
- **Match History Feed:** Compact timeline/table showing date, players, commanders played, winner crown, turn count, and click-to-expand full seat summary.

> **Decision / Notes (Auth, Lobby, Stats Aesthetics):**
> _Add your thoughts here..._

---

## 7. Target Viewports, Motion & Design Handoff

### 7.1 Target Viewports & Devices
Rank what matters most for v1 polish:
- [ ] **1440p / 1080p Desktop Monitors** (primary 4-player battlefield experience)
- [ ] **13"–14" Laptops (1280×800 / 1440×900)** (must stay comfortable without cramped overlap)
- [ ] **Tablet Landscape (iPad)** (deckbuilder + playable tabletop)
- [ ] **Mobile Portrait** (deckbuilder & stats browsing only — gameplay stays desktop/tablet)

### 7.2 Animation & Motion Density
- [ ] **Snappy & Functional (100–180ms)** — Crisp hover lifts, smooth opacity/drawer transitions, zero sluggishness during fast turns.
- [ ] **Expressive Tabletop Motion (200–350ms)** — Smooth card draw slides, tap rotations, stack pop-ins, subtle victory/commander-damage pulses (always respecting `prefers-reduced-motion`).
- [ ] **Audio Cues (Optional / Muted by Default):** Soft ping when priority passes to you or your turn begins?

### 7.3 Accessibility & Keyboard Ergonomics
- [ ] Colorblind-safe indicators (icons/shapes alongside color for WUBRG mana, buffed/damaged P/T, and combat status)
- [ ] Keyboard shortcuts cheatsheet (`Space` = Pass Priority, `F` = Full Control, `Z` = Request Undo, `Esc` = Cancel / Peek Board)

### 7.4 Design System & CSS Token Handoff
The starter theme lives in **`src/styles/tokens.css`**. If you have a palette or typography system ready (Figma variables, Tailwind config, or hex codes), you can map them directly onto these semantic tokens:

```css
/* Surfaces & Borders (v1 neutral dark starter values shown in comments) */
--bg-canvas: ;          /* starter: #0c0e12 */
--bg-surface: ;         /* starter: #141820 */
--bg-elevated: ;        /* starter: #1c222d */
--border-subtle: ;      /* starter: #252c39 */
--border-strong: ;      /* starter: #3a4559 */

/* Text & Brand Accent */
--text-primary: ;       /* starter: #edf1f7 */
--text-secondary: ;     /* starter: #a4b0c3 */
--text-muted: ;         /* starter: #6e7b91 */
--accent-primary: ;     /* starter: #3b82f6 */
--accent-hover: ;       /* starter: #60a5fa */

/* MTG Mana Colors */
--mana-w: ;             /* starter: #f4eed7 */
--mana-u: ;             /* starter: #4a90d9 */
--mana-b: ;             /* starter: #9b7bb8 */
--mana-r: ;             /* starter: #e06453 */
--mana-g: ;             /* starter: #4ca973 */
--mana-c: ;             /* starter: #9ca3af */

/* Gameplay Status Cues */
--status-buff: ;        /* starter: #34d399 */
--status-damage: ;      /* starter: #f87171 */
--status-warning: ;     /* starter: #fbbf24 */
--status-success: ;     /* starter: #22c55e */

/* Radii & Typography */
--radius-sm: ;          /* starter: 4px */
--radius-md: ;          /* starter: 8px */
--radius-lg: ;          /* starter: 12px */
--font-sans: ;          /* starter: Inter, ui-sans-serif, system-ui, ... */
--font-mono: ;          /* starter: "JetBrains Mono", ui-monospace, ... */
```

### Design Files / Links / Assets
- **Figma / Penpot / Moodboard URL:** _[paste link here]_
- **Screenshots / Mockups Folder (optional):** _e.g. `docs/design/`_
- **Top 3 Visual Priorities to Tackle First:**
  1. _..._
  2. _..._
  3. _..._
