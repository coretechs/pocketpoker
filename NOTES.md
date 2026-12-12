# Notes — pocketpoker

Progress snapshot and gotchas for the next session. (Last updated after the
admin back office and the first two backlog items, 2026-12-12.)

## Where things stand

- **All five refactoring phases are done**: engine → betting/sidepots →
  server state machine + protocol v1 → client rebuild → quality pass.
- **Every Phase 5 extra and every open design decision has shipped** since
  the quality pass: chip-stack persistence (`server/stacks.js`, a JSON file
  of settled stacks), spectator mode (`join` with `spectator: true`), the
  multi-table lobby UI, pot-fraction raise presets (½/¾ pot plus the free
  slider), per-table blinds config, and seeded RNG (`engine/rng.js`,
  `Table { seed }`).
- **UI overhaul Phases 1a–4a shipped** (commits `15ce6b7` → `4c18dfb`):
  oval felt table (radial gradient + `border-radius: 50%`), seats pinned
  around the ring perimeter, dealer button + SB/BB blind pills, enlarged
  board cards with drop shadows, chip-like gold pot plaque, and poker-style
  3D action buttons (red Fold, blue Call / green Check, gold Raise, dark
  All-in) with hover/active/disabled states. Pure CSS; HTML/JS unchanged.
- **Admin back office (2026-12-12)**: `/admin` (linked in the header) is a
  standalone password-protected page beside the game — the live roster of
  every seated player across the tables, with real-time chip overrides.
  `server/admin.js` gates a small sibling protocol over the same socket bus
  (`adminLogin` / `adminRoster` / `adminSetChips`); `Lobby.roster()` and
  `Lobby.setChips()` do the work. An override is the new settled truth: it
  persists to the stacks file, logs to the table, and syncs every snapshot,
  so the felt shows it mid-hand. Players stood for busting stay on the
  roster, flagged `stood` (dimmed on the page), until they re-seat — a
  busted rejoiner otherwise sits only until the next hand start and then
  stands again, silently gone; an override on a stood player writes the
  store, and their re-seat picks the top-up up. The password comes from
  `ADMIN_PASSWORD` (default `admin`); the roster is pushed after overrides
  and registry changes, and the page polls every two seconds.
- **Sit-down button (2026-12-12)**: a stood player keeps their socket, and
  `sync()` now reaches seatless "player" sessions (spectators aside) — their
  snapshot carries `stood: { chips, canSit }`, `canSit` being the
  `evictShortStacks` bar (chips ≥ bb). The client swaps the action row for a
  green "Sit down" button — class `sitDown`, styled off the positional
  Fold/All-in rules — that re-emits `join`, the plain re-seat; short of the
  big blind it's a hint spelling out the gap instead. An admin top-up
  syncs the view live (`setChips` → `sync`).
- **143 tests, lint clean.** `npm test` (node --test), `npm run lint`,
  `npm start` → http://localhost:8442. Engine + socket tracing: `DEBUG=1`.
- **Seat boxes (2026-12-12)**: the ring seats went from one-line bars to
  compact three-row boxes — identity (disc/pill/name), money (stack, street
  wager, hand total once it differs), status & cards. Long names ellipsize
  behind a `title`; the boxes are ~9rem wide instead of the bar's ~16rem,
  which also relieves the right-edge overflow the narrow-screen query fights.
- **Admin toolkit (2026-12-12)**: the back office grew past chip overrides —
  `adminStand` stands a seated player up (cash-out, dead money, grace lapsed
  at once) and keeps them on the roster as stood, or drops a seatless session
  outright; `adminTables`/`adminStartTable`/`adminCloseTable` manage the rooms
  (force-start without the dealer gate, close an empty table and drop the
  sessions bound to it); `adminBroadcast` announces into every table's log;
  `adminSessions` lists the registry with each held seat's grace countdown
  (`graceEndsAt` on the session, armed by the disconnect handler); and
  `adminLogout` signs the socket out. The page grew a tables panel, a
  sessions table, an announce line, and a sign-out button; pushes cover the
  roster and the registry, the rest rides the two-second poll. `wireAdmin`
  now takes `sessions`; the server warns at boot when `ADMIN_PASSWORD` is
  still the default.
- **Cleanup pass (2026-12-12)**: dead-weight sweep after the audit — the 11
  orphaned card-back images are gone (only `b1fv` was ever referenced), the
  empty `favicon.ico` was replaced with a real poker-chip icon linked from
  both pages, the express `cors` middleware came out (the app is
  same-origin; socket.io keeps its own CORS), `app.set("json spaces")` and
  the orphaned `TableRoom`/`DEFAULT_PASSWORD` exports went, `poker.js` is
  trimmed to Table/Player/DEFAULT_BLINDS (its tests now require `engine/*`
  directly), and `.gitignore` was reduced to the Node-relevant set.
- **Dependency refresh + codebase audit (2026-12-12)**: eslint 8 → 10 with
  the flat config (`eslint.config.mjs`, unused globals trimmed) and express
  4 → 5, both green. Dead code swept: `Player.unsetWager`, the write-only
  `Player.action` field, unused re-exports (`poker.js`'s `createRng`,
  evaluator's `pointMap`/`straights`), `stacks.js`'s `START_CHIPS` (the
  buy-in lives in `Player`'s constructor), the client's unused `listTables`
  export, unused CSS (`.hover`, empty `#header`/`@media` rules, vendor-
  prefixed keyframes), and legacy `.gitignore` entries. Style normalized:
  `node:`-prefixed builtin requires everywhere, no stray `"use strict"`,
  file-header comment on every source and test file.

- **Two backlog items shipped (2026-12-12)**: cross-tab identity — the
  client's `playerId`/`playerName`/`tableName`/`spectator` moved from
  `sessionStorage` to `localStorage` (`client/main.js`, `state.js`,
  `actions.js`), so the persisted stacks finally work across tabs, windows,
  and restarts; the admin page's `adminPassword` stays in `sessionStorage`
  on purpose, and gotcha 7 carries the per-browser flip side. And an
  `adminLogin` throttle: wrong passwords count per handshake address, and
  `maxFails` (default 5) locks an address out for `lockMs` (default 30s,
  doubling with every failed round) — the `locked` ack spells out the
  seconds left; `start({ adminThrottle: { maxFails, lockMs } })` overrides.
- **Two-windows polish (2026-12-12)**: the shared-identity flip side got its
  due after a live run — a window pushed `replaced` steps back to the lobby
  (clearing only its own view, never the stored identity the live window
  owns) instead of freezing on a ghost seat whose actions all fail
  `not-seated`; and a stand now always converges the stacks file — `standUp`
  saves even when the value never changed since the join wrote the buy-in to
  memory (the repro: join, grace-stand, file still `{}`).

## Gotchas worth remembering

These cost debugging time; don't "simplify" them away:

1. **`Table.stand()` does not evaluate the street.** Its contract: repair
   indices/button, push the leaver's wagers as dead money — the *caller*
   (`lobby.standUp`, and the stand tests in `table.test.js`) then calls
   `evaluateStreet()`. If you make stand() self-evaluating, check the
   double-evaluation paths first.
2. **`payouts()`'s `potTotal !== committed` adjustment is the dead-money
   path**, not fractional-chip residue. Mid-hand stands leave the leaver's
   wagers in the pot while the leaver is gone from `entries`, so the pot
   exceeds the sum of commitments; the adjustment folds the difference into
   the main pot. Removing it silently eats the dead money (the stand/leave
   protocol tests catch it).
3. **`Betting`'s constructor skips dead lead seats.** Phase 5's mixed-strategy
   fuzz found the stall: a postflop street starting on a player who folded or
   shoved preflop left `current` on someone `canAct` rejects. The constructor
   now walks to the next `ableAt` seat. Preflop first-to-act is `button+3`,
   postflop `button+1` — both nominal; the real lead may pass on.
4. **The sims' `random` strategy has no fold option** — it only raises/calls/
   checks. Fold paths are covered by `allFold` and the `mixed` test. If you
   extend the strategies, keep at least one that folds aggressively.
5. **Client tests** (`test/client.test.js`): each test builds a fresh jsdom
   from the real `html/index.html` and re-imports `client/render.js` with a
   cache-busting query (`?v=N`); `state.js`/`actions.js` stay cached and share
   one `STATE` — reset it via `reset()`. The harness must register
   `onChange(render)` (main.js does this on boot) or `notify()` renders
   nothing. `actions.js` binds one fake socket via `global.io` on first
   import; `fake.sent` records emitted intents.
6. **Chip conservation invariant**: Σ chips + Σ street wagers + Σ pot entries
   is constant through a hand, asserted after *every* action in the sims. Any
   engine change that breaks it will show up there first.
7. **Stacks are keyed by `playerId`, and the client's identity lives in
   `localStorage`** (`client/main.js`): it survives tabs, windows, and
   restarts, so the persisted stack in `stacks.json` is picked up anywhere.
   The flip side: two windows of one browser share the `playerId` — the
   second join replaces the first socket, which is pushed `replaced` and
   steps back to the lobby (a frozen ghost view would fail every action
   "not-seated"). Multi-seat testing wants separate browsers, profiles, or
   an incognito window. The admin page's `adminPassword` deliberately stays
   in `sessionStorage`.
8. **Standing cashes the player out**: `standUp` persists the leaver's chips
   as they leave — mid-hand, that is the table stack minus the wagers just
   turned into dead money. Without it a rejoin resumed the older settled
   stack and minted the difference (the same chips also sit in the pot).
   And `joinPlayer` refuses a seated rename onto another player's name:
   the engine's blinds eviction leaves *by name*, so two players under one
   name would evict the wrong seat.
9. **`close()` halts the lobby**: `srv.close()` runs `Lobby.halt()` (every
   room's start/turn/result timers) and `Sessions.clearGrace()` (every
   grace timer). Left running, a shut-down room keeps cycling hands —
   deal, timeout, payout — and rewrites the stacks file behind the closed
   door. The protocol suite deletes its tmp stacks dir after the last test,
   so the stray write surfaced as an ENOENT uncaughtException attributed to
   an unrelated, long-finished test. Don't move the halt out of `close()`.
10. **The admin stand pushes its stood entry *after* `standUp`**: a mid-hand
    `adminStand` resolves the hand and syncs inside `standUp`, before the
    stood entry exists — the stander's first post-stand snapshot still
    carries `stood: null`. Their sit-down view arrives with the next sync
    (`nextHand` after `resultMs`, which sets `waiting` first). The protocol
    test waits on `x.stood`, so keep the push in `Lobby.stand` and don't
    expect the view on the first frame.

## Next-time candidates

- **Replays / hand history**: the seeded RNG is the deterministic foundation,
  but nothing server-side uses it yet — rooms always
  deal from the crypto default, and there's no way to record or replay a
  hand. `Table { seed }` + a per-room seed would unlock it.
- **Escalating blinds**: the last un-taken blinds option — per-table
  config shipped; escalating per round/level has not.
- ~~**Cross-tab identity (the big one)**~~ — done (2026-12-12): the identity
  moved from `sessionStorage` to `localStorage`, so persisted stacks work
  across tabs, windows, and restarts. The admin page's `adminPassword`
  stays in `sessionStorage` on purpose; the per-browser flip side is
  gotcha 7.
- **Stacks-store browser**: an admin view over the raw stacks file — every
  persisted stack, including the players seated nowhere — with set/delete,
  so a ghost stack can be found and cleared. `StackStore` exposes only
  get/set/save today; it needs a list and a delete surface.
- **Ban list**: a persisted list of banned players checked in the `join`
  handler and managed from /admin. The key needs deciding — playerId
  survives a rename, names are what the engine's eviction paths use, and a
  determined player controls neither. Persistence belongs beside
  stacks.json (a second JSON file, same shape of store).
- ~~**adminLogin rate limiting**~~ — done (2026-12-12): wrong passwords
  count per handshake address; `maxFails` (default 5) locks the address out
  for `lockMs` (default 30s), doubling with every failed round. The `locked`
  ack spells out the seconds left; `start({ adminThrottle })` overrides.
- Housekeeping: `package.json` version bumped to 1.0.0 (all refactoring phases
  and UI overhaul Phases 1a–4a shipped). The favicon is now a real chip icon
  (`images/favicon.ico`, linked from both pages); `serve-favicon` stays for
  the bare `/favicon.ico` requests browsers make.
- **UI overhaul Phase 5**: polish and responsiveness — mobile-friendly layout,
  color scheme refinement, animations for dealing/betting, accessibility.
  The audit of 2026-12-12 turned this into the concrete backlog below.
- ~~**Outdated packages**~~ — done: eslint 10 (flat config) and express 5
  are in `package.json`, tests and lint green. Watch express 5's API
  changes (path-to-regexp v8: `*` routes need a name, e.g. `/*splat`) if
  new routes are ever added.

### UI cleanup backlog (from the 2026-12-12 audit)

Suggested order: A1 → A4 → A2 → B6, then the rest. Items 1–4 are pure
refactors with no visual change (verify by screenshot diff); 5–8 are small
fixes; C and D are the visible-polish phase.

**A. Code organization (CSS/JS structure)**

1. **Replace positional button selectors with classes** — the biggest one.
   `client.css` styles the action buttons entirely by position
   (`#playerButtons button:nth-child(2)`, `:nth-last-child(2)`,
   `:first-child`, `:last-child`), with a long comment apologizing for it.
   `actionButton()` in `client/render.js` creates classless buttons. Give it
   a class parameter (`actionButton(text, fn, "fold")` → `.btnFold`,
   `.btnCall`, `.btnPreset`, `.btnAllin`, …) and delete every `nth-child`
   rule. Same fix in `admin.css`: `#rosterBody td:nth-child(5)` etc.
   color cells by position.
2. **Split the shared base out of the two stylesheets** — `client.css` and
   `admin.css` duplicate the `body`, `input`, and `button` rules
   (monospace-on-black look). Extract a small `css/base.css` linked from
   both pages, leaving each page file page-specific.
3. **Retire the phase-marker comments and re-section `client.css`** —
   `/* --- rebuilt client (phase 4) --- */` and `/* --- poker action
   buttons (phase 4a) --- */` are history, not structure. Rename sections
   functionally: *base*, *header*, *felt & cards*, *seat ring*,
   *action buttons*, *lobby*, *log & chat*, *responsive*. 628 lines in one
   file is fine if the sections are honest.
4. **Introduce design tokens (`:root` custom properties)** — the accent
   colors are hardcoded and duplicated across `client.css` (`.seatChips`
   `#99ff99`, `.seatWager` `#ffdd44`, `skyblue`, `orangered`), `admin.css`
   (the same `#99ff99`/`#ffdd44`/`#aaaaaa`), and the `KIND_CLASS` log
   colors in `render.js`. Tokens (`--chip-green`, `--wager-gold`,
   `--accent`, `--felt-*`, …) consumed by both stylesheets make the
   admin page and the game consistent by construction.
5. **Fix the small dead/conflicting declarations** —
   `#gameCards, #playerCards { height: 96px }` is immediately overridden by
   `#gameCards { height: 8.2rem }` a few lines down; the first rule's
   height only meaningfully applies to `#playerCards`. Also
   `label { float: left }` is a float-era leftover that could fold into the
   flex rows.

**B. Layout robustness**

6. **Decouple the seat ring from the felt's magic-number lift** —
   `#playerList { min-height: 17rem; margin-top: -17.2rem }` pins the ring
   over `#main` by matching two hand-tuned numbers (comments document the
   −17.2 vs 17 mismatch); any felt height change breaks it silently. Make
   `#playerList` absolutely positioned inside `#main` (which is
   `position: relative` already) so the ring sizes to the felt instead of
   guessing it.
7. ~~**Handle the >12-seat overlap**~~ — done (2026-12-12): tables cap at
   nine seats (`MAX_PLAYERS` in `server/lobby.js`); the join handler refuses
   a tenth fresh joiner with `table-full`, the registry carries `max`, and
   the lobby row shows "full" with a disabled Join button. The ring's slots
   10–12 are now spare room, not a bug.
8. **Card-back styling via attribute selector** — `img[src$="b1fv.png"]`
   couples style to the filename. `cardImg()` already knows when it draws a
   back; give it a `cardBack` class and drop the `[src$=]` rule.

**C. Visual consistency**

9. **Reconcile `#playerBox` with the palette** — flat `#999999` gray
   against dark translucent seats, green felt, and the gold pot plaque: the
   one element that reads like a different app. Restyle it as a dark card
   like `.seat`, keeping gold/skyblue for identity.
10. **Give the log panel real behavior** — `#messages` is `height: 25vh;
    overflow: hidden`, so entries are silently clipped with no way to
    scroll. `overflow-y: auto` with the newest on top (already the render
    order), or an explicit "N more lines above" affordance.
11. **Unify the small buttons** — the lobby Join buttons and the seat `⇄`
    swap are plain default buttons while the action row has the poker-button
    treatment. At minimum a shared `.btnQuiet` style so the page has two
    button tiers (primary vs. utility) instead of three.

**D. Responsive & accessibility (Phase 5's substance)**

12. **Focus and reduced-motion states** — the action buttons have
    hover/active/disabled but no `:focus-visible` ring, and `.fade-in-image`
    re-animates on every board re-render with no `prefers-reduced-motion`
    guard. Both small, self-contained wins.
13. **Mobile pass on the ring layout** — the 768px/600px queries shrink type
    and unwrap the ring below the box. Structural option: below ~600px,
    switch the ring to a simple vertical seat list (the pre-ring layout)
    rather than fighting absolute positions — the nth-child machinery is
    already bypassed there.
14. **Countdown semantics** — the `data-countdown` spans tick text content
    only; `aria-label`/`role="timer"` on them is nearly free since
    `renderTimers()` already touches them.