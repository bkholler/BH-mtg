# Card Game Animation & Tabletop UX Research Brief (`BH-mtg`)

> **Scope & Design Guardrail:** This engineering research brief synthesizes proven board-layout, readability, kinetic game-feel, and VFX techniques from **MTG Arena**, **Hearthstone** (*motion/juice principles only — NOT Hearthstone's tavern/oval visual aesthetic, which is explicitly dropped per `AGENTS.md`*), and **Yu-Gi-Oh! Master Duel**, translated into a **100% client-side, 60fps React + Tailwind v4 + CSS/SVG blueprint** hosted on Firebase Hosting and mapped directly onto `BH-mtg`'s live `src/ui/vfx/` and `src/ui/game/` architecture.

---

## 1. Comparative Benchmark: Top Digital TCGs

### 1.1 MTG Arena — Spatial Board Clarity, Keywords & Stack Ergonomics

| Area | What Works Well in MTG Arena | Known UX Pain Points to Avoid in `BH-mtg` | Direct Mapping to `BH-mtg` |
| :--- | :--- | :--- | :--- |
| **Board Topology** | Frontline **Creatures** closest to the combat clash line; backline **Lands** anchored at the outer edge; mirrored opposing sides make combat alignment intuitive. | Multi-player Commander boards don't fit a 1v1 split without crowding non-creature permanents. | Preserved in both **Focus-Seat** and **2×2 Quad** layouts (`displayPrefs.ts`), with Creatures frontline, Lands backline, and dedicated matte **Artifacts** / **Enchantments** flank trays (`getDedicatedZoneCategory` in `helpers.tsx`). |
| **Stacked Lands** | Identical basic lands collapse into an overlapping pile with open/tapped counts, reclaiming ~35% horizontal space. | **Shifting Hitbox Bug:** When manually tapping lands out of a stack, cards slide out mid-click and shift the clickable area, causing mis-taps. | Keep `StackedLandTile` (`BattlefieldCard.tsx`) as a **stationary click hitbox** showing `N ready / M tapped` + stacked depth shadow so rapid multi-tapping never shifts under the cursor. |
| **Stack & Priority Rail** | Floating LIFO stack on the right/center-right with visible targeting lines from stack items to targets; clear contextual `Pass` / `Resolve` button + `Full Control` badge. | Deep trigger stacks compress into overlapping icons that require tedious hovering; auto-pass surprises players when priority skips silently. | Pair `RightSidebar.tsx`'s LIFO stack with **Master Duel-style numeric chain badges** and **hover-to-tether SVG Bézier target lines**; keep `Your Priority` badge + `Space` shortcut + `Full Control` toggle prominent in `TopControlBar.tsx`. |
| **Spell & Zone VFX** | Distinct silhouettes for **Counterspell** (arcane blue ring + crack/shatter → GY), **Destroy** (fracture/ember → GY), and **Exile** (ethereal radial dissolve → Exile). | **Control-Steal Disorientation:** Cards stolen via *Act of Treason* / *Control Magic* often snap abruptly across sides without clear lingering owner/controller cues. | Use **FLIP bounding-box cross-board flight** + violet-cyan SVG capture arc (`steal` event) + persistent subtle `"Stolen · <Owner>"` chip when `controllerId !== ownerId`. |
| **Hover Zoom** | Instant enlarged card preview + keyword reminder definitions; hovering Auras/Equipment highlights attached host permanents. | Sluggish zoom delay *or* overly aggressive popup overlays that block adjacent cards and cause rapid hover-flicker loops. | Use **stationary card wrappers** + **65ms enter debounce / 85ms exit hysteresis** (`useHoverIntent`) so sweeping across the board never thrashes `RightSidebar`'s Card Inspector. |

#### Diegetic Keyword Visual Matrix (MTG Arena → Restrained Matte `BH-mtg`)

To preserve our calm matte obsidian playmat (letting real Scryfall card art carry color richness), represent keywords via **two synchronized layers**:
1. **Crisp SVG Icon Chips** (`KeywordBadgeStrip` in `src/ui/vfx/KeywordBadgeStrip.tsx`) — always legible on `Arena Art Tile` mode and in the Card Inspector, with accessible reminder tooltips.
2. **Restrained Diegetic Card Treatment** (`src/ui/vfx/vfx.css`) — subtle, priority-ranked single primary rim/elevation treatment so multi-keyword Commanders never turn into neon rainbow soup:

| Keyword | Diegetic Tabletop Signal | Restrained Matte Implementation (`vfx.css` / `KeywordBadgeStrip.tsx`) |
| :--- | :--- | :--- |
| **Flying** | Elevated slightly above grounded creatures with deeper soft shadow. | Soft vertical float (`translate: 0 -2px`, subtle cool sky shadow) + wing SVG badge. **Avoid permanent `will-change`** on idle cards. |
| **Trample** | Grounded heavy-impact chevron; excess damage splashes past blockers to player. | Earth-emerald base glint + combat spillover slash/popup on defending player when trample damage exceeds blocker toughness. |
| **Deathtouch** | Venomous emerald glint / droplet icon signaling 1 damage = lethal. | Crisp emerald inner hairline + droplet SVG badge (high contrast against dark matte frames). |
| **Lifelink** | Warm golden-ivory heart/plus badge; damage spawns healing stream to controller. | Warm ivory-gold rim accent + heart-cross SVG + synchronized emerald `+N` life popup over controller's life pill. |
| **First Strike** | Sharp steel blade glint; resolves in its own isolated combat beat. | Cool silver hairline + **angled single spear/blade SVG** (*recommend distinguishing from Flash's lightning bolt in `KeywordBadgeStrip.tsx`!*). |
| **Double Strike** | Dual silver-gold blade glint; two consecutive combat-damage beats. | Dual-tone gold-silver hairline + crossed twin-blades SVG + double-beat clash flash. |
| **Hexproof / Shroud / Ward** | Translucent arcane ward barrier; targeting arrow turns muted-red/rejected on illegal hover. | Cerulean (`hexproof`), violet (`shroud`), or sky (`ward`) subtle `::after` shimmer + hex-shield SVG; show inline `"Hexproof — cannot target"` feedback if hovered during `pendingCast`. |
| **Indestructible** | Metallic gold bastion frame; deflects destroy effects with metallic sheen. | Warm brushed-gold inset frame + bastion-shield SVG (highest diegetic rim priority). |
| **Menace** | Crimson dual-threat silhouette; blocks single-blocker assignment cleanly. | Muted crimson inner hairline + twin-silhouette SVG + `"Needs 2+ blockers"` hint in `YourBattlefield`'s Declare Blockers bar. |
| **Vigilance** | Upright stance during attacks; shield/eye emblem. | Ivory hairline + eye/shield SVG; card stays at `0°` (`!tapped`) while showing crimson `ATK` badge so players instantly see it can still block. |
| **Haste** | Warm ember sheen; suppresses `"Sick"` summoning-sickness overlay on turn played. | Subtle ember edge glint + flame SVG; omit `"Sick"` pill immediately on ETB. |

---

### 1.2 Hearthstone — Kinetic Card Feel & "Game Juice" (Motion Only, Matte Styling)

Hearthstone's physical tactility comes from **motion timing and physics curves**, not from tavern wood textures. Every principle below translates cleanly into our restrained dark-obsidian matte aesthetic:

1. **4-Beat Combat & Impact Timing Envelope (Total ~520–640ms, Non-Blocking):**
   - **Anticipation (Wind-up):** `80–110ms`, `cubic-bezier(0.4, 0, 1, 1)` — card pulls slightly back (`translateY(+4px) scale(0.97)`) to telegraph intent.
   - **Strike / Lunge:** `140–180ms`, `cubic-bezier(0.12, 0.85, 0.25, 1)` — fast acceleration along the FLIP vector toward the blocker or defending player seat.
   - **Hit-Stop (Impact Freeze-Frame):** `45–65ms` micro-hold at peak contact (`scale(1.04)`) paired with localized target flash — creates perceived physical weight on a 2D glass screen without delaying game logic.
   - **Shake & Recovery:** `220–280ms`, `cubic-bezier(0.22, 1, 0.36, 1)` — damped horizontal recoil (`-4px → +4px → -2px → +1px → 0`) on the struck card/seat while the attacker eases smoothly back to its lane.
   - *Motion Safety:* Keep any board-level trauma shake capped at `≤2.5px` (massive board wipes / lethal hits only) and disable completely under `prefers-reduced-motion` or `animations: false`.

2. **Spring-Damped Fanned Hand Lift (Zero Flicker):**
   - Arrange hand cards along a gentle parabolic arc:
     - Angle: `deg = (i - mid) * Math.min(2.6, 18 / Math.max(handCount, 1))`
     - Vertical drop: `arcY = Math.pow(i - mid, 2) * 1.4`
   - Hover lift curve: `180ms cubic-bezier(0.175, 0.885, 0.32, 1.18)` (light spring overshoot, zero bounce jank) with `transform-origin: center bottom`.
   - **Neighbor Parting:** Gently shift immediate siblings `±12px` away from the hovered card (`:has()` or React `hoveredIndex`) so overlapping card titles and mana pips open smoothly like physical cards in hand.

3. **Dynamic Quadratic Bézier Targeting & Attack Arrows:**
   - Draw in a single viewport `<svg className="pointer-events-none fixed inset-0 z-40">`:
     ```ts
     const midX = (x0 + x1) / 2;
     const midY = (y0 + y1) / 2;
     const dist = Math.hypot(x1 - x0, y1 - y0);
     // Subtle upward arch so the arrow clears intermediate permanents
     const cx = midX;
     const cy = midY - Math.min(dist * 0.22, 92);
     const pathD = `M ${x0} ${y0} Q ${cx} ${cy} ${x1} ${y1}`;
     const angleDeg = (Math.atan2(y1 - cy, x1 - cx) * 180) / Math.PI;
     ```
   - **Semantic Color Coding (Restrained Matte Saturation):**
     - Attack / Hostile Damage: Soft Crimson (`#f87171`)
     - Spell Target / Blocker Assignment: Cerulean (`#60a5fa`)
     - Selected / Confirmed Target: Amber (`#fbbf24`)
     - Control-Steal Tether: Arcane Violet → Cyan (`#a78bfa` → `#38bdf8`)
   - **4-Player Commander Anti-Spaghetti Rule (Hybrid Mode):** Never leave 15 overlapping arrows permanently on screen across 4 seats. Render clean badges by default, and draw crisp Bézier arcs **during `pendingCast` targeting, during `declare_attackers` / `declare_blockers` drafting, and on hover of any stack item or attacking/blocking creature**.

4. **Anchored Floating `-N` / `+N` Damage & Heal Popups:**
   - Spawn directly over `[data-vfx-player="<id>"]` (life total) or `[data-vfx-card="<id>"]` (creature damage), not only in a fixed top-center strip.
   - Motion: `0% { opacity: 0; transform: translate3d(0, 8px, 0) scale(0.84) }` → `16% { opacity: 1; transform: translate3d(0, -4px, 0) scale(1.1) }` → `30% { scale(1) }` → `100% { opacity: 0; transform: translate3d(0, -26px, 0) scale(0.95) }` over `1500ms`.
   - **Collision Scatter:** When multiple damage popups hit the same seat or adjacent cards within 200ms, apply a deterministic horizontal/radial offset (`(idx % 3 - 1) * 18px`) so numbers never overlap unreadably.

5. **Restrained Playable-Card Glow (Zero Visual Noise):**
   - Reserve glow **strictly** for cards you can legally act on *right now* (`playableLandIds`, `castableSpellIds`, `canAttackIds`, `canBlockIds`).
   - Use a calm `1.5px` semantic rim + soft downward ambient shadow + `translateY(-4px)` subtle resting elevation in Hand (Emerald = Land, Cerulean = Spell, Warm Gold = Commander). Non-playable cards stay completely quiet at matte resting elevation.

---

### 1.3 Yu-Gi-Oh! Master Duel — Zone Boundaries, Chain Links & Speed Ergonomics

1. **Clearly Demarcated Recessed Board Zones:**
   - Master Duel excels at spatial legibility by framing every functional zone in a crisp hairline boundary that **only illuminates when relevant** (legal target zone, active priority seat, or active combat lane).
   - In `BH-mtg`, keep `.mtg-zone-tray` quiet (`rgba(255,255,255,0.06)` border) at rest, and elevate border contrast subtly (`rgba(96,165,250,0.38)` or seat accent) *only* when that zone contains legal targets or active priority.

2. **Numbered LIFO Chain Badges & Resolution Cascade (`RightSidebar.tsx`):**
   - Master Duel's clearest UX innovation is stamping every item on the chain with an explicit **Chain Link number (`#1`, `#2`, `#3`...)** and counting backward as effects resolve.
   - In `RightSidebar.tsx`:
     - Label bottom-to-top order explicitly: oldest item = **`#1`**, newest/top item = **`#N · Resolves Next`** (with controller color stripe).
     - Hovering any stack card highlights its `sourceInstanceId` and `targets` directly on the battlefield + draws a curved SVG Bézier tether so all 4 players immediately trace complex instant-speed stack wars.

3. **Unmistakable Silhouettes for Graveyard vs. Exile & Removal Types:**
   - **Avoid Master Duel's GY/Banish Misclick Trap:** Players under pressure misclick Graveyard vs. Banished when both are identical square boxes side-by-side.
   - Give **Graveyard** and **Exile** distinct visual silhouettes in `HandAndZonesDock.tsx`:
     - **Graveyard:** Flat matte stacked card-slab showing **top graveyard card art preview** + slate/violet count badge.
     - **Exile:** Slightly recessed/dashed portal slot with amber-gold/ethereal rim + rotated ghost-card silhouette so it cannot be mistaken for GY even in peripheral vision.
   - **Distinct Removal Silhouettes (already nicely differentiated in `TableVfxLayer.tsx`!):**
     - Destroy → Crimson radial fracture cracks + hit-shake.
     - Exile → Counter-rotating white-gold concentric vortex dissolve.
     - Counter → Cobalt arcane diamond/ring shatter.
     - Steal → Violet-cyan capture arc beam + cross-board FLIP flight.

4. **Crisp Inspection Overlays & "Peek Board" Ergonomics:**
   - For `ZoneViewerModal.tsx`: support a quick **Visual Grid ↔ Compact List** toggle (matching `OpponentBoardModal`'s full-card grid when browsing Graveyard/Exile).
   - For `PendingChoiceModal.tsx` (Scry, Tutor, Discard, Modal, Undo Approval): add a **"Peek Board"** button (and hold `Alt` shortcut) that drops the modal to `opacity: 0.12; pointer-events: none;` with a small floating `"Return to Prompt"` pill so players can inspect opponent mana/boards before deciding!

5. **Solving the "Animation Tax" (Speed Multiplier & Non-Blocking Input):**
   - Master Duel's #1 community complaint is unskippable fixed-speed animations slowing down combo turns.
   - **Golden Rule for `BH-mtg`:** Animations are 100% **decoupled visual projections** of already-committed deterministic `GameState` snapshots — they must **NEVER** lock `onDispatchAction` or block passing priority!
   - Expose a 3-state **VFX Speed** control in `displayPrefs.ts` (`Normal 1×` / `Snappy 2×` / `Reduced`) wired to a single CSS variable `--vfx-speed` on the table root (`1` or `2`), scaling all keyframe durations via `calc(var(--dur) / var(--vfx-speed))`.

---

## 2. Web + Firebase Hosting 60fps Implementation Blueprint

Everything below runs **100% client-side** in Vite + React + Tailwind v4 with zero server compute, zero external asset CDNs, zero `dangerouslySetInnerHTML`, and full compatibility with static Firebase Hosting (`dist/`).

### 2.1 Live Codebase Audit: Critical CSS & Compositor Fixes Found in `src/ui/`

Auditing the live `src/ui/vfx/` and `src/ui/game/` files surfaced **4 concrete issues** that can be fixed immediately for a dramatic jump in smoothness and visual fidelity:

#### Issue A: Tapped Card Hover Transform Collision (`BattlefieldCard.tsx` + `tabletop.css`)
- **Where:** `src/ui/game/BattlefieldCard.tsx` (lines 206–214 & 609–618) and `src/ui/game/tabletop.css` (lines 50–69).
- **Root Cause:** `.mtg-table-card` and `.mtg-card-tapped-frame` sit on the **same `<div>`**, and both set the `transform` shorthand (`rotate(90deg)` vs `:hover { transform: translateY(-6px) rotateX(-10deg) scale(1.045) }`). Hovering a tapped `Full Card` overwrites `rotate(90deg)`, violently snapping the tapped card upright to `0°` (looking untapped!) and triggering boundary flicker. Conversely, in `Arena Art Tile` mode, inline `style={{ transform: 'rotate(12deg) translateY(2px)' }}` overrides `.mtg-table-card:hover`, disabling hover lift on tapped tiles.
- **Fix (GPU-Native CSS Individual Transform Properties):**
  ```css
  /* tabletop.css — compose rotation independently from hover translate/scale/tilt! */
  .mtg-card-tapped-frame {
    rotate: 90deg;
    transform-origin: center center;
    transition: rotate 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .mtg-card-untapped-frame {
    rotate: 0deg;
    transform-origin: center center;
    transition: rotate 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .mtg-tile-tapped {
    rotate: 12deg;
    translate: 0 2px;
  }
  /* Hover lift uses transform (or scale/translate) without touching rotate! */
  .mtg-perspective-3d .mtg-table-card:hover {
    transform: translate3d(0, -6px, 0) rotateX(-10deg) scale(1.045);
  }
  ```

#### Issue B: Fanned Hand Bottom-Edge Hover Flicker (`tabletop.css:82-94`)
- **Where:** `.mtg-hand-card:hover { transform: translateY(-14px) rotate(0deg) scale(1.09) !important; }` applied directly to the card button.
- **Root Cause:** Hovering the bottom 14px lifts the hit-box above the pointer → fires `mouseleave` → drops back under pointer → fires `mouseenter` → rapid flicker loop.
- **Fix (Stationary Hit-Box Slot + Hearthstone Spring Lift):**
  ```css
  .mtg-hand-slot {
    position: relative;
    flex-shrink: 0;
  }
  .mtg-hand-card {
    transform-origin: center bottom;
    transition: transform 185ms cubic-bezier(0.175, 0.885, 0.32, 1.18);
  }
  .mtg-hand-slot:hover {
    z-index: 35;
  }
  .mtg-hand-slot:hover .mtg-hand-card {
    transform: translate3d(0, -18px, 0) rotate(0deg) scale(1.1) !important;
  }
  ```

#### Issue C: Main-Thread Paint Animations + Multi-Keyword / Target-Ring Collisions (`vfx.css` + `BattlefieldCard.tsx`)
- **Where:** `src/ui/vfx/vfx.css` (lines 14–336) and `src/ui/game/BattlefieldCard.tsx` (lines 213 & 616).
- **Root Causes:**
  1. Every `.vfx-pulse-*` keyframe animates `box-shadow` and `filter` (triggering main-thread **Paint** every frame instead of GPU compositor-only `transform`/`opacity`).
  2. `.vfx-kw-flying` sets permanent `will-change: translate` on every flying permanent, risking VRAM layer bloat on dense 4-player Commander tables, and `.vfx-kw-hexproof` / `.vfx-kw-shroud` run infinite `filter: brightness()` paint loops.
  3. Every `.vfx-kw-*` class sets `box-shadow` directly on the card: multi-keyword creatures overwrite earlier keyword auras, AND inline `style={{ boxShadow }}` on `BattlefieldCard` (for `isTargetable`/`isActiveAttacker`) completely clobbers `.vfx-kw-*` shadows.
- **Fix (Compositor-Only `::after` Glow Layer + Priority-Capped Aura):**
  - Move active pulse glow and keyword rim onto a `pointer-events: none; position: absolute; inset: -1px; border-radius: inherit;` **`::after` pseudo-element** whose `box-shadow` is **static**, animating **ONLY `opacity`, `translate`, and `scale`**!
  - Remove `will-change` from idle `.vfx-kw-*` classes; apply `will-change: transform, opacity` strictly to transient `.vfx-pulse-*` / `.vfx-burst-stage` elements.
  - In `cardVfx.ts`, emit at most **1 priority-ranked diegetic rim class** (`indestructible > hexproof/shroud > ward > deathtouch > lifelink > double-strike/first-strike > haste > trample > menace > vigilance`) plus `.vfx-kw-flying` (elevation-only, non-conflicting!) while `KeywordBadgeStrip` shows all keywords cleanly.

#### Issue D: `TableVfxLayer` Banner Placement Overlaps `RightSidebar` (`TableVfxLayer.tsx:544`)
- **Where:** `src/ui/vfx/TableVfxLayer.tsx` line 544 (`absolute right-4 top-16`) inside `position: fixed; inset: 0;`.
- **Root Cause:** On desktop (`lg:`), `RightSidebar` occupies the rightmost `340px–372px` (`LIFO Stack` sits right at `top-16` on the right!). Event banners render directly on top of the Stack right when counterspells/triggers happen.
- **Fix:** Anchor `TableVfxLayer` inside `<main className="relative flex-1 ...">` (the tabletop column itself, using `position: absolute; inset: 0;`), OR offset the banner container `right-4 lg:right-[360px] xl:right-[392px]` so banners always float cleanly over the top-right corner of the **playmat**, never over the Stack or Inspector!

---

### 2.2 DOM Anchor Registry + FLIP Flight Vectors (Steal, Combat & Targeted Spells)

To elevate `TableVfxLayer` from center-screen bursts to true **board-aware 4-player tabletop choreography** (working seamlessly in both `Focus-Seat` and `2×2 Quad` modes):

1. **Tag Stable DOM Anchors in `src/ui/game/` (3 one-line data attributes):**
   - `BattlefieldCard.tsx`: `data-vfx-card={instance.instanceId}`
   - `YourBattlefield.tsx` & `OpponentsStrip.tsx` (life pill / seat header): `data-vfx-player={player.id}`
   - `HandAndZonesDock.tsx` (library/GY/exile buttons): `data-vfx-zone={`${myPlayerId}:${zone}`}`

2. **Cross-Board FLIP Flight Hook for Stealing & Zone Transitions (`useLayoutEffect`):**
   ```ts
   // Lightweight client-side FLIP cache (zero React re-renders during motion)
   const rectCache = new Map<string, DOMRect>();

   export function snapshotCardRects(root: HTMLElement | null): void {
     if (!root) return;
     root.querySelectorAll<HTMLElement>('[data-vfx-card]').forEach((el) => {
       const id = el.dataset.vfxCard;
       if (id) rectCache.set(id, el.getBoundingClientRect());
     });
   }

   export function playFlipFlight(instanceId: string, node: HTMLElement, durationMs = 420): void {
     const prev = rectCache.get(instanceId);
     if (!prev) return;
     const next = node.getBoundingClientRect();
     const dx = prev.left - next.left;
     const dy = prev.top - next.top;
     if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;

     // Web Animations API (100% compositor-only, auto-cleans transform on finish!)
     node.animate(
       [
         { transform: `translate3d(${dx}px, ${dy}px, 0) scale(1.06)` },
         { transform: `translate3d(${dx * 0.35}px, ${dy * 0.35 - 18}px, 0) scale(1.09)`, offset: 0.45 },
         { transform: 'translate3d(0, 0, 0) scale(1)' },
       ],
       { duration: durationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
     );
   }
   ```
   - **Why Web Animations API (`element.animate`)?** Unlike mutating `node.style.transform`, WAAPI runs entirely on the browser compositor thread, composes additively with CSS `rotate: 90deg` tap state, and leaves zero stale inline styles when finished (and is safely guarded by `typeof node.animate === 'function'` for JSDOM tests!).

3. **Coordinate-Anchored `TableVfxLayer` Upgrades:**
   - Extend `VfxEvent` with optional `sourcePlayerId?: string` (populated on `steal` in `detectVfxDiff` with `prevCard.controllerId`).
   - Query `[data-vfx-player="${id}"]` and `[data-vfx-card="${id}"]` inside `TableVfxLayer` (falling back gracefully to the existing center-stage coordinates when an anchor isn't mounted, e.g., collapsed opponent seat or JSDOM test):
     - **Floating Life Deltas (`-4`, `+3`):** Float directly out of the affected player's life badge!
     - **Steal Capture Arc:** Draw a live quadratic Bézier SVG beam from `[data-vfx-player={sourcePlayerId}]` (or cached card `prevRect`) directly to `[data-vfx-card={targetInstanceId}]`!
     - **Hover / Combat / Cast Bézier Arrows:** Render a single `<svg>` layer drawing smooth curved arrows from hovered Stack item → its `targets`, from `pendingCast` card → live pointer / hovered legal target (updating `<path d>` via a DOM `ref` inside `onPointerMove` for **0 React re-renders at 60fps**!), and from declared attackers → defending seats/blockers.

---

### 2.3 Commander Mass-Event Batching & Queue Ergonomics (`useGameVfx.ts`)

In 4-player Commander, single actions frequently affect 8–25 cards simultaneously (`Wrath of God`, `Blasphemous Act`, `Cyclonic Rift`, `Windfall`, `Avenger of Zendikar`). `detectVfxDiff` already groups `token` and `mill` — extend the exact same coalescing pattern to **all mass transitions**:

| Scenario | Current Behavior in `detectVfxDiff` | Recommended Batched Behavior |
| :--- | :--- | :--- |
| **Board Wipe (`Wrath of God`, 9 creatures destroyed)** | Emits 9 separate `destroy` banners, overflowing `MAX_STORED_EVENTS` and showing only 3 arbitrary card names. | When `≥3` cards share a transition (`destroy`, `exile`, `bounce`, `combat_damage` on creatures, `buff`) in one state diff: collapse banners into **1 compound banner** (`"Board Wipe · 9 Permanents Destroyed"`, detail listing first 2 names + `"+7 more"`), while still emitting individual `cardPulses` (capped at 16) with staggered CSS delay (`--vfx-delay: min(i * 32ms, 260ms)`). |
| **Mass Bounce (`Cyclonic Rift`)** | Emits 12 separate `bounce` banners. | Collapse into `"Mass Bounce · 12 Permanents Returned"` + 1 sweeping bounce ring. |
| **Mass Buff (`Craterhoof` / Anthem / Proliferate)** | Emits N separate `buff` banners. | Collapse into `"Team Buff · 7 Creatures Empowered"` + staggered emerald upward pulses across creatures. |
| **Multi-Card Damage (`Blasphemous Act`)** | Emits N separate `combat_damage` banners. | Collapse into `"Mass Damage · 10 Creatures Hit (-13)"` + synchronized hit-shake + scattered floating `-13` numbers. |
| **Speed & Reduced Motion** | Binary `On` / `Reduced / Off`. | Add `--vfx-speed` CSS multiplier (`Normal 1×` / `Snappy 2×` / `Off`) and scale `useGameVfx` timer durations (`EVENT_DURATION_MS / speed`, `PULSE_DURATION_MS / speed`) so fast-paced Commander turns feel razor-sharp. |

---

### 2.4 Hover-Inspection & Opponent-Focus Anti-Flicker Hook (`GameTableView.tsx`)

Replace raw `setHoveredCardId` mouse handlers with a tiny `useHoverIntent` helper so sweeping across a dense table or hand never thrashes the Card Inspector, and reuse the same pattern with longer timings (`150ms` enter / `180ms` leave grace) for **Hover-to-Enlarge Opponent Focus** in `3D Focus` mode:
- **Safe Hover Corridor for Opponent Focus:** Attach `onMouseEnter` (cancel close timer) / `onMouseLeave` (start 180ms close timer) to **both** the top-ridge opponent seat trigger *and* the enlarged opponent focus panel (or nest the panel in a shared wrapper with a `pt-2 -mt-2` invisible hover bridge) so sliding the pointer down from the ridge onto an opponent's cards to inspect them never triggers accidental collapse!
- **Three Tabletop Presets (`3D Focus`, `4-Player Full Quad`, `3D Tilted Quad`):** Because `data-vfx-card` and `data-vfx-player` resolve live `getBoundingClientRect()` coordinates on demand (and `rotateX(11°–14°)` preserves screen-space projected `DOMRect`s cleanly), DOM-anchored life popups, SVG Bézier targeting arrows, and WAAPI FLIP steal flights work automatically across all 3 presets with zero layout-specific coordinate math!

```ts
// 65ms entry debounce on cold hover; 0ms instant swap when already inspecting; 85ms exit grace
// (Pass 150, 180 for Hover-to-Enlarge Opponent Focus in 3D Focus mode)
export function useHoverIntent(enterMs = 65, exitMs = 85) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef<string | null>(null);

  const onInspectHover = useCallback((nextId: string | null) => {
    if (timerRef.current) clearTimeout(timerRef.current);

    if (nextId === null) {
      timerRef.current = setTimeout(() => {
        activeRef.current = null;
        setHoveredId(null);
      }, exitMs);
      return;
    }

    // Already inspecting a card? Swap immediately for snappy browsing across adjacent cards
    if (activeRef.current !== null) {
      activeRef.current = nextId;
      setHoveredId(nextId);
      return;
    }

    timerRef.current = setTimeout(() => {
      activeRef.current = nextId;
      setHoveredId(nextId);
    }, enterMs);
  }, [enterMs, exitMs]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  return { hoveredId, onInspectHover };
}
```

---

## 3. Direct Adoption Map for `@ui-vfx` and `@ui-game`

| Priority | Improvement | Owner | Exact Target File(s) | Effort |
| :---: | :--- | :---: | :--- | :---: |
| **P0** | Fix **tapped-card hover transform collision** (use CSS `rotate: 90deg` / `rotate: 12deg` so hovering tapped cards never snaps them upright or kills lift) + **stationary `.mtg-hand-slot` wrapper** to eliminate bottom-edge hand hover flicker. | `@ui-game` | `src/ui/game/tabletop.css`, `src/ui/game/BattlefieldCard.tsx`, `src/ui/game/HandAndZonesDock.tsx` | Small (~25 lines) |
| **P0** | Move `TableVfxLayer` event banners **inside the tabletop column** (or offset past `RightSidebar`) so banners never cover the LIFO Stack during counterspell/trigger chains. | `@ui-vfx` / `@ui-game` | `src/ui/vfx/TableVfxLayer.tsx`, `src/ui/game/GameTableView.tsx` | Small (~10 lines) |
| **P0** | Make `vfx.css` **100% GPU compositor-only**: animate `::after` `opacity` + `translate`/`scale` instead of `box-shadow`/`filter` in `@keyframes`; remove permanent `will-change` from `.vfx-kw-flying`; cap `getCardVfxClass` to 1 priority-ranked rim aura + optional `.vfx-kw-flying` so multi-keyword cards and inline target rings never clobber each other. | `@ui-vfx` | `src/ui/vfx/vfx.css`, `src/ui/vfx/cardVfx.ts` | Medium (~60 lines) |
| **P1** | Add **Commander mass-event coalescing** in `detectVfxDiff` for `destroy`, `exile`, `bounce`, `buff`, and creature `combat_damage` (`≥3` simultaneous → 1 compound summary banner + staggered pulses) and attach `sourcePlayerId` on `steal` events. | `@ui-vfx` | `src/ui/vfx/useGameVfx.ts`, `src/ui/vfx/types.ts` | Medium (~50 lines) |
| **P1** | Add **`data-vfx-card` / `data-vfx-player` anchors** + **DOM-anchored life popups, cross-board FLIP steal flight, and SVG Bézier targeting/combat arrows** (hybrid mode: on hover, during `pendingCast`, and during Declare Attackers/Blockers). | `@ui-game` + `@ui-vfx` | `BattlefieldCard.tsx`, `YourBattlefield.tsx`, `OpponentsStrip.tsx`, `TableVfxLayer.tsx` | Medium (~90 lines) |
| **P1** | Add **Master Duel-style numeric LIFO Chain badges (`#1`..`#N · Resolves Next`)** + hover-to-highlight stack source & targets, plus a **`Stolen · <Owner>` badge** when `controllerId !== ownerId`. | `@ui-game` | `src/ui/game/RightSidebar.tsx`, `src/ui/game/BattlefieldCard.tsx` | Small (~30 lines) |
| **P2** | Add **`useHoverIntent` (65ms/85ms hysteresis)** in `GameTableView.tsx`, **"Peek Board" transparency toggle** on `PendingChoiceModal.tsx`, distinct **Graveyard (top-card slab) vs. Exile (portal silhouette)** styling in `HandAndZonesDock.tsx`, **`--vfx-speed` (`1×` / `2×` / `Off`)** option in `displayPrefs.ts`, and a distinct spear/blade icon for `First Strike` vs. `Flash` in `KeywordBadgeStrip.tsx`. | `@ui-game` + `@ui-vfx` | `GameTableView.tsx`, `PendingChoiceModal.tsx`, `HandAndZonesDock.tsx`, `displayPrefs.ts`, `KeywordBadgeStrip.tsx` | Medium (~80 lines) |
