# Notes — pocketpoker

Progress snapshot and gotchas for the next session. (Last updated after the
spectator-mode commit, 2026-12-11.)

## Where things stand

- **All five refactoring phases are done** — see the status block in
  `REFACTORING_PLAN.md`. Engine → betting/sidepots → server state machine +
  protocol v1 → client rebuild → quality pass. Chip-stack persistence and
  spectator mode have shipped since.
- **105 tests, lint clean.** `npm test` (node --test), `npm run lint`,
  `npm start` → http://localhost:8442. Engine + socket tracing: `DEBUG=1`.
- The plan's *optional* Phase 5 extras are unbuilt (below), as are the two
  open decisions in §7 of the plan.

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

## Next-time candidates

- **Optional Phase 5 items** left: a multi-table lobby UI (the registry
  already supports named tables; the client only shows one at a time).
  Persistence and spectator mode are done: `join` with `spectator: true`
  gives a seat-less watch whose snapshots carry no hole cards — not even
  the showdown reveal.
- **Open decisions (plan §7)**: raise granularity (currently a free slider —
  presets like ½/¾ pot or fixed limits would be a client+protocol tweak) and
  blinds structure (fixed 10/25 in `Table`; per-table config would flow from
  `Lobby` options into the engine).
- **Seeded RNG**: the engine shuffles with `crypto`; the plan's design notes
  mention "deterministic given a seeded RNG" for replays. `engine/deck.js`
  is the single place to inject an RNG.
- Housekeeping: `package.json` version is still 0.0.1; `serve-favicon` is a
  dep solely for one static file (fine, but could go if it ever bothers).