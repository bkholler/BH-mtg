# BH-mtg — Private MTG Commander Web App

A private **Magic: The Gathering — Commander** web application built for a close-knit group of 5–10 friends. Play 2–6 player Commander pods (optimized for 4-player tables), solo goldfish new brews, or jam games against local AI bots—backed by a deterministic TypeScript rules engine, live Scryfall card data, Archidekt deck importing, and a pure serverless Firebase backend.

---

## Features

- **Hybrid TypeScript Rules Engine:** Enforces core Commander rules—turn phases/steps, LIFO stack, priority (`Auto-Pass` & `Hold Full Control`), combat & power/toughness tracking, mana pools, commander tax & 21 commander damage, Partner/Background pairings, poison counters, London mulligan, soft deck legality warnings, and host-approved Undo.
- **Play Any Deck Immediately (Tiered Automation + Tabletop Assist):** Combines hand-scripted Commander staples and an Oracle-text auto-compiler with always-available **Tabletop Assist** manual controls (life, poison, commander damage, counters, P/T overrides, zone moves, tokens, stack resolution) so obscure cards never soft-lock a game.
- **Flexible Game Modes:** Multiplayer 2–6 player pods, **Solo Goldfish**, and **AI Bot** opponents.
- **Archidekt-Style Deckbuilder & Scryfall Search:** Organize decks by custom categories, type, CMC, or color; import directly from **Archidekt URLs** or **pasted text exports** (preserving custom categories); live Scryfall REST API search cached automatically in IndexedDB.
- **Pod Statistics:** Tracks player winrates, match history, top commanders, and most-played cards (both by decklist inclusion and actual casts in games).
- **Private Serverless Multiplayer:** Pure Firebase Hosting + Cloud Firestore + Google Sign-In with a **strict email whitelist** enforced at both the Auth gate and `firestore.rules`.
- **Clean, Swappable Starter UI:** Intentionally minimal, dark, CSS-token-driven starter UI ready for custom visual design (the Hearthstone aesthetic in `MTG.md` was dropped).

---

## Quick Start

> **Windows PowerShell Users:** If `.ps1` script execution is restricted on your machine, use `npm.cmd` and `npx.cmd` as shown below. (macOS/Linux/Git Bash users can run bare `npm` / `npx`.)

```powershell
# 1. Install dependencies
npm.cmd install

# 2. Start the local dev server (launches automatically in Local Dev Mode)
npm.cmd run dev

# 3. Run unit & component tests
npm.cmd run test
```

Additional useful scripts:
```powershell
npm.cmd run typecheck    # Strict TypeScript check (tsc --noEmit)
npm.cmd run test:watch   # Vitest in watch mode
npm.cmd run build        # Production build to dist/
npm.cmd run preview      # Preview production build locally
```

---

## Automatic Local Dev Mode

You do **not** need a Firebase project or `.env.local` file to run, test, or design UI for BH-mtg.

Whenever `VITE_FIREBASE_*` environment variables are not configured, the app automatically starts in **Local Dev Mode**:
- Uses an instant local mock profile (no Google login required).
- Persists decks, games, and pod stats in browser storage.
- Ships with bundled sample Commander decks so you can immediately open the Deckbuilder, launch Solo Goldfish, play against AI Bots, or inspect 4-player Commander board states.
- Vite automatically proxies `/api/archidekt -> https://archidekt.com/api` so Archidekt URL imports work locally out of the box.

---

## Architecture at a Glance

```text
src/
├── types/              # Canonical shared TypeScript domain contracts
├── engine/             # 100% headless pure TS rules engine, Oracle compiler & AI bots (no React/DOM/Firebase)
├── services/           # Firebase Auth/Firestore, Local Dev Mode fallback, Scryfall + IndexedDB, Archidekt, stats
├── data/               # Bundled sample Commander decks & static data
├── styles/tokens.css   # Tailwind v4 + semantic CSS design tokens
└── ui/                 # Swappable React presentation components (zero rules logic)
```

---

## Documentation & Onboarding

- **[`AGENTS.md`](AGENTS.md)** — Full engineering handbook for human & AI collaborators: aligned technical decisions, strict architectural boundaries, and safe UI collaboration guide.
- **[`docs/UI_DESIGN_QUESTIONS.md`](docs/UI_DESIGN_QUESTIONS.md)** — Structured UI/UX design questionnaire for shaping the visual direction (fill out via PR or run an interactive `/grill-me` session in Antigravity).
- **[`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md)** — Step-by-step guide to configuring Firebase (`BH-MTG`), enabling Google Auth, deploying `firestore.rules` & `firestore.indexes.json`, managing the strict email whitelist, and deploying with `firebase.cmd deploy`.
