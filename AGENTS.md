# AGENTS.md — Engineering & Collaborator Guide

Welcome to **BH-mtg** (`https://github.com/bkholler/BH-mtg`), a private **Magic: The Gathering — Commander** web application built for a close-knit pod of 5–10 friends.

This file is the authoritative engineering handbook for **human contributors** and **AI coding assistants** (including collaborators cloning this repository in Antigravity). Read this before making changes.

> **Note on `MTG.md`:** `MTG.md` is the original raw brainstorm note kept for historical reference. Whenever `MTG.md` and `AGENTS.md` differ, **`AGENTS.md` is authoritative.**

---

## 1. Visual & UI Direction (Important for UI Collaborators)

> **CRITICAL:** The Hearthstone-like visual aesthetic mentioned in `MTG.md` was **explicitly dropped**.

- **Visual and UI direction belongs to our UI designer collaborator.**
- The v1 starter UI is intentionally **clean, neutral, minimal, dark-themed, and CSS-token-driven** so it functions immediately without locking you into opinionated visual chrome.
- You do **not** need to touch rules logic, Firebase config, or backend code to redesign the entire look and feel of the app.
- **Start here if you are working on UI/UX:**
  1. Read & fill out [`docs/UI_DESIGN_QUESTIONS.md`](docs/UI_DESIGN_QUESTIONS.md) — either directly in a GitHub PR or by launching an interactive `/grill-me` design interview inside Antigravity pointed at that file.
  2. Customize global design tokens in `src/styles/tokens.css` (palette, typography, radii, mana colors, buff/damage status cues).
  3. Redesign or replace presentation components inside `src/ui/` while keeping the headless engine and service contracts intact.
  4. Use **Local Dev Mode** (automatic when no Firebase `.env.local` is present) to test real 4-player Commander board states, Solo Goldfish, AI Bots, the Deckbuilder, and Pod Stats immediately after `git clone`.

---

## 2. Project Vision & Aligned Technical Decisions

### Core Scope
- **Audience:** Private friend group (5–10 players max). No public matchmaking, no ranked ladders, no public sign-ups.
- **Game Modes:**
  - **2–6 Player Commander Pods** (optimized for 4-player tables).
  - **Solo Goldfish** (1-player deck testing, opening hand mulligans, and turn sequencing).
  - **AI Bot Opponents** (local heuristic bots that can fill seats for solo practice or partial pods).

### Hybrid TypeScript Rules Engine
Commander spans ~30,000+ Magic cards. Full hardcoded scripting for every card in MTG history is unrealistic for a small friend-group app, yet pure manual tabletop simulators lack real turn/priority/combat enforcement. We use a **Hybrid Rules Engine**:

1. **Deterministic Core Commander Rules (`src/engine/`):**
   - Full turn structure (phases & steps), LIFO stack, priority passing (including `autoPass` and `holdFullControl`), and state-based actions.
   - Combat engine (declare attackers, declare blockers, damage assignment, power/toughness tracking with base/permanent/temporary modifiers and marked damage, keyword combat interactions).
   - Mana pool, tapping/untapping, land-play limits, and mana payment.
   - Commander-specific rules: 40 starting life (configurable), 21 combat damage per commander tracking, commander tax (+2 generic per prior command-zone cast), **Partner** & **Background** pairing support, poison counters (10 lethal), and **London Mulligan** (with configurable free first mulligan).
   - **Soft Deck Legality Warnings:** Deck validation highlights issues (card count, color identity, singleton violations, commander pairing) as non-blocking warnings so friends can still play house-rule or work-in-progress decks.
   - **Host-Approved Undo:** Players can request an undo; the room host approves/denies to roll back mistakes cleanly in casual games.
2. **Tiered Card Automation (`AutomationTier`):**
   - `'scripted'` — Hand-scripted high-impact Commander staples and mechanics.
   - `'compiled'` / `'partial'` — Oracle-text auto-compiler translating common Magic phrasing (draw, ramp, removal, ETB triggers, buffs, tokens, mana abilities, keywords) into structured `CompiledCardEffect`s.
   - `'manual'` + **Tabletop Assist Fallback** — Always-available manual controls (`MANUAL_ADJUST_LIFE`, `MANUAL_ADJUST_POISON`, `MANUAL_ADJUST_COMMANDER_DAMAGE`, `MANUAL_DRAW`, `MANUAL_MILL`, `MANUAL_MOVE_CARD`, `MANUAL_TOGGLE_TAP`, `MANUAL_ADD_COUNTER`, `MANUAL_MODIFY_PT`, `MANUAL_CREATE_TOKEN`, `MANUAL_SHUFFLE_LIBRARY`, `MANUAL_RESOLVE_TOP_STACK`, `SET_CUSTOM_GROUP`) so **any Archidekt deck is immediately playable** without soft-locking on obscure interactions.

### Pure Firebase Serverless + Strict Email Whitelist + Local Dev Mode
- **Hosting & Backend:** Firebase Hosting (static Vite SPA in `dist/`) + Cloud Firestore real-time listeners + Firebase Google Authentication. No dedicated game server to maintain.
- **Host-Authoritative Multiplayer Sync:**
  - Players submit typed `RoomActionIntent` documents to `rooms/{roomId}/actions/{actionId}`.
  - The room host runs the deterministic TypeScript rules engine and publishes updated public state on `rooms/{roomId}` plus hidden-information slices (hands, library order) to `rooms/{roomId}/privateViews/{playerId}`.
  - Firestore rules restrict `privateViews/{playerId}` reads strictly to that seat's `playerId` or the room's `hostUid`.
- **Strict Email Whitelist (Zero Public Access):**
  - Only explicitly whitelisted Google accounts can sign in or read/write any Firestore document.
  - Enforced at **two layers**:
    1. **Firestore Security Rules (`firestore.rules`)** — Authoritative server-side enforcement. Every collection (`users`, `decks`, `rooms`, `privateViews`, `actions`, `matches`, `stats`) requires `isWhitelisted()`, which checks `request.auth != null && request.auth.token.email != null && request.auth.token.email_verified == true && exists(/databases/$(database)/documents/whitelist/$(request.auth.token.email.lower()))`. The `whitelist/{emailId}` collection allows authenticated users to read *only* their own lowercase email document and denies all client writes.
    2. **Client Auth Gate** — Validates against `VITE_ALLOWED_EMAILS` (if configured) and the user's own `whitelist/{lowercase_email}` document immediately upon Google Sign-In, signing out and blocking non-whitelisted accounts with a clear message.
- **Automatic Local Dev Mode:**
  - When `VITE_FIREBASE_*` env vars are absent (the default right after `git clone`), the service layer automatically switches to a zero-config **Local Dev Mode** backed by browser storage + mock local identity + bundled sample Commander decks.

### Card Data, Deckbuilding & Pod Stats
- **Scryfall Live API + IndexedDB Cache:** Cards are fetched on demand from the live Scryfall REST API and cached locally in IndexedDB for instant repeat lookups and polite rate limiting.
- **Archidekt Deck Import (Dual Path):**
  1. **Direct Archidekt URL Import:** Works seamlessly in local dev via Vite's built-in proxy (`/api/archidekt -> https://archidekt.com/api`, locked strictly to numeric deck paths `/decks/\d+` for security). In production, supports an optional CORS proxy via `VITE_ARCHIDEKT_PROXY_URL`.
  2. **Pasted Archidekt Text Export:** Always works in both dev and production with zero CORS dependencies, preserving custom Archidekt categories, quantities, and commander designations.
- **Pod Statistics:** Tracks player winrates, completed match history, best-performing commanders, and most-played cards (both by decklist inclusion and actual casts recorded during games).

---

## 3. Strict Architectural Boundaries

Every contributor (human or AI) **must** respect these module boundaries. Keeping layers decoupled ensures our UI designer can overhaul the entire frontend without risking rules regressions, and engine contributors can test rules in milliseconds without booting React or Firebase.

```text
BH-mtg/
├── AGENTS.md                   # This guide
├── README.md                   # Project overview & quick start
├── docs/
│   ├── UI_DESIGN_QUESTIONS.md  # UI/UX design questionnaire for visual direction
│   └── FIREBASE_SETUP.md       # Firebase project, whitelist & deploy runbook
├── firebase.json               # Hosting + Firestore config
├── firestore.rules             # Strict email whitelist security rules
├── firestore.indexes.json      # Firestore composite indexes
├── vite.config.ts              # Vite + React + Tailwind v4 + /api/archidekt proxy
├── vitest.config.ts            # Vitest (jsdom) test configuration
└── src/
    ├── types/                  # Canonical shared TypeScript contracts (API layer)
    ├── engine/                 # 100% HEADLESS pure TS rules engine, compiler & AI bots
    ├── services/               # Firebase, Local Dev fallback, Scryfall, Archidekt, stats
    ├── data/                   # Bundled sample Commander decks & static reference data
    ├── styles/
    │   └── tokens.css          # Tailwind v4 import + semantic CSS custom properties
    └── ui/                     # Swappable React presentation components & layouts
```

### Hard Boundary Rules

| Directory | Owns | MUST NOT Import / Do |
| :--- | :--- | :--- |
| `src/types/` | Canonical domain interfaces (`card.ts`, `deck.ts`, `game.ts`, `room.ts`, `stats.ts`, `index.ts`). | Zero runtime side effects; zero React, DOM, or Firebase SDK imports. Treat changes as cross-layer contracts. |
| `src/engine/` | Pure TypeScript rules reducer, turn/phase/stack/combat/mana logic, Commander tax & damage, Oracle-text compiler, scripted staples, AI bot decision logic. | **ZERO React, JSX, DOM (`window`, `document`), CSS, IndexedDB, `fetch`, or Firebase imports.** Must stay deterministic and unit-testable in Vitest. |
| `src/services/` & `src/data/` | Firebase Auth/Firestore adapters, automatic Local Dev Mode storage/auth fallback, Scryfall client + IndexedDB cache, Archidekt URL/text parser, pod stats aggregation, sample decks. | **ZERO React components or UI styling.** Expose clean TypeScript functions/interfaces consumed by `src/ui/`. |
| `src/styles/tokens.css` | `@import "tailwindcss";` and semantic design tokens (`--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--border-subtle`, `--border-strong`, `--text-primary`, `--text-secondary`, `--text-muted`, `--accent-primary`, `--accent-hover`, `--mana-w/u/b/r/g/c`, `--status-buff/damage/warning/success`, `--radius-sm/md/lg`, `--font-sans`, `--font-mono`). | Keep semantic token names stable when restyling so components automatically inherit theme updates. |
| `src/ui/` | React views, layouts, battlefield board, hand dock, stack viewer, Tabletop Assist controls, Archidekt-style deckbuilder, lobby, auth gate, stats dashboard. | **ZERO MTG rules logic.** Do not mutate `GameState` directly, do not duplicate legality/combat/commander-tax math in JSX. Dispatch typed `GameAction`s to the engine/service layer and render returned state. |

### Path Alias
- TypeScript and Vite configure `@/*` -> `src/*`. Prefer `@/types`, `@/engine/...`, `@/services/...`, `@/ui/...` over deep relative paths (`../../../`).

---

## 4. Local Development & Verification Commands

### Important Windows PowerShell Note
On many Windows machines, PowerShell's default execution policy blocks `.ps1` shims (`npm.ps1`, `npx.ps1`, `firebase.ps1`). **If you use Windows PowerShell, always run `npm.cmd`, `npx.cmd`, and `firebase.cmd` instead of bare `npm`, `npx`, or `firebase`.** (macOS, Linux, Git Bash, and CMD users can use standard `npm` / `npx` / `firebase`.)

### Everyday Commands

```powershell
# Install dependencies
npm.cmd install

# Start local dev server (includes /api/archidekt proxy + automatic Local Dev Mode)
npm.cmd run dev

# Type-check with TypeScript (strict mode)
npm.cmd run typecheck

# Run full unit & component test suite once
npm.cmd run test

# Run tests in watch mode while iterating
npm.cmd run test:watch

# Type-check and create production bundle in dist/ (tsc --noEmit && vite build)
npm.cmd run build

# Preview production bundle locally
npm.cmd run preview
```

### Pre-Commit / PR Verification Checklist
Before opening a PR or finishing an AI coding session:
1. `npm.cmd run typecheck` passes with zero errors.
2. `npm.cmd run test` passes all unit and UI tests.
3. `npm.cmd run build` succeeds cleanly.
4. Boundary sanity check:
   - No React/DOM/Firebase imports leaked into `src/engine/`.
   - No MTG rules calculations leaked into `src/ui/`.
   - No secrets or `.env.local` files staged in Git.

---

## 5. Guide for UI Collaborators Using Antigravity

If you are cloning this repository to design or refine the visual experience in Antigravity:

1. **Clone & launch immediately (no Firebase needed):**
   ```powershell
   git clone https://github.com/bkholler/BH-mtg.git
   cd BH-mtg
   npm.cmd install
   npm.cmd run dev
   ```
   The app opens directly in **Local Dev Mode** with sample Commander decks, Solo Goldfish, AI Bot pods, the Deckbuilder, and sample Pod Stats ready to inspect.
2. **Shape the design system interactively:**
   - Open [`docs/UI_DESIGN_QUESTIONS.md`](docs/UI_DESIGN_QUESTIONS.md).
   - You can fill in your choices manually, or prompt Antigravity (e.g., `/grill-me` using `docs/UI_DESIGN_QUESTIONS.md`) to walk you through each design area and record your final decisions back into the doc.
3. **Iterate safely in your UI sandbox:**
   - Start with `src/styles/tokens.css` to transform global colors, typography, mana accents, and radii across the entire app in minutes.
   - Refine or rebuild components under `src/ui/` while keeping existing `GameAction` dispatches and service hooks intact.
   - Tell your AI assistant: *"Follow `AGENTS.md`: keep changes inside `src/styles/` and `src/ui/`, do not put rules logic in UI components, and do not modify `src/engine/` or `firestore.rules`."*
4. **Verify before pushing a PR:** Run `npm.cmd run typecheck`, `npm.cmd run test`, and `npm.cmd run build`.

---

## 6. Related Documentation
- [`README.md`](README.md) — Quick overview & getting started.
- [`docs/UI_DESIGN_QUESTIONS.md`](docs/UI_DESIGN_QUESTIONS.md) — Structured UI/UX design questionnaire for our visual redesign.
- [`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md) — Step-by-step Firebase setup, strict email whitelist administration, optional Archidekt CORS proxy, and deployment guide.
