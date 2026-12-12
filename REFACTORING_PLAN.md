# Pocket Poker — Refactoring Plan

Goal: turn the partially-built prototype into a **high-quality, server-authoritative,
multiplayer Texas Hold'em game** over WebSockets, with real betting, real pots, and
a real test suite.

> All phases complete — for the current state, gotchas, and next-time candidates,
> see `NOTES.md`.

## Status

- [x] **Phase 0 — Baseline & guardrails** (2026-12-11): `npm test` runs `node --test test/`
  (38 tests), `npm run lint` wired (eslint, 0 errors/warnings), dead deps removed
  (`request`, `config`, `uglify-es`), `cors` declared, `VERSION`/`INSTANCE`/`onAny`
  logging removed, `test.js` scratch script deleted (superseded by `test/simulation.test.js`).
- [x] **Phase 1 — Engine fixes** (2026-12-11): pure modules extracted to
  `engine/deck.js` + `engine/evaluator.js` (re-exported from `poker.js` for
  compatibility). Bugs #1–#7, #10 fixed with regression tests; chip-conservation
  property tests over 300-round simulations (all-call, 3x-escalation, pre-flop
  fold-outs, random bot, all-ins, heads-up). `bets()`'s injectable `wagerFn` was
  later removed entirely with the phase 2 betting engine.
- [x] **Phase 2 — Betting engine** (2026-12-11): `engine/betting.js` (per-street state
  machine: turn order incl. heads-up, min-raise rules, short all-in shoves, reopen
  semantics, BB option, acted-once-around detection) and `engine/pots.js` (exact side
  pots from total commitments, dead money folded into the pot below, same-eligibility
  merge). Table integration: `startHand()` / `act(playerId, action, amount)` with
  automatic street advancement, all-in runouts, and fold-out awards; `payouts()` now
  awards each side pot independently with odd chips to the first winner left of the
  button. Old `bets()`/`validActions()`/`checkEnd()`/`folds`/`allIns`/`sidepot` removed;
  Player gained `total`/`folded`/`allIn`. 60 tests: betting + pots unit tests, table
  integration tests, and 300-round simulations (all-call, escalate, shove, fold-out,
  random, heads-up) asserting chip conservation after every action.
- [x] **Phase 3 — Server state machine + protocol** (2026-12-11): relay-only root
  `server.js` replaced by `server/`: `lobby.js` (named-table registry + room
  lifecycle waiting → inhand → showdown → waiting, auto-start grace, per-turn
  action timer with timeout check/fold, bounded event log, per-viewer sanitized
  `state` snapshots — hole cards to their owner only, legal actions to the actor
  only), `connection.js` (playerId-keyed sessions: deduped, reconnect resumes
  the seat, disconnect grace period), `handlers.js` (protocol v1 — in:
  `join`/`leave`/`sit`/`start`/`action`/`chat`, out: `state`/`event`/`error`,
  every payload validated and acked; dealer-only `start`, in-turn-only actions,
  all-in sugar, raise clamping). Engine: `Table.stand()` (mid-hand-safe leave —
  street wagers become dead money, betting indices repaired), `lastPayouts`
  recording, and betting now ignores card-less mid-hand joiners (they sit out
  until the next hand). 8 socket-level integration tests (`test/protocol.test.js`);
  73 tests, lint clean. The bundled phase-0 client still speaks the old
  protocol until phase 4 rebuilds it.
- [x] **Phase 4 — Client rebuild** (2026-12-11): `client/` rebuilt as modules —
  `state.js` (single snapshot + event log, deduped tail, capped at 50),
  `render.js` (signature-keyed in-place re-renders: seats, board, pot, dealer
  controls, action buttons), `actions.js` (intents → emits, ack failures surface
  as log errors), `main.js` (identity, subscriptions, timer tick). Server-driven
  UI: dealer-only "Start hand" with auto-start countdown, fold/check/call/raise
  slider/all-in for the actor with per-turn clock, per-seat chips/bets/status,
  seat swaps between hands, opponent card backs, showdown reveals, peek toggle,
  reconnect hint, severity-styled log via `textContent` (XSS fixed). Protocol v1
  served over `/client` as ES modules. 9 jsdom client tests (`test/client.test.js`,
  jsdom added as devDependency); 82 tests, lint clean.
- [x] **Phase 5 — Quality pass** (2026-12-11): fuzz hardening — simulations now
  validate every pot's payout (full payment, winners live contributors) and add
  a mixed-strategy round (per-player random strategy), which **found a real
  engine bug**: a postflop street could start on lead with a player who folded
  or shoved preflop (`Betting` placed `current` at `(button+1) % len`
  unconditionally), stalling the hand — fixed by skipping to the next seat that
  can act, with two regression tests (folded seat, all-in seat). Logging gated
  behind `DEBUG=1` (engine + socket errors); test-side `console.log` silencing
  removed. `this.sidepots` write-only field and the fractional-chip carry-over
  (`Table.chips`, the "forfeited" pot entry, the payout adjustment's old
  rationale) swept per §3 — the adjustment stays, re-explained as the dead-money
  path for mid-hand stands. `README.md`: architecture, game rules, protocol v1
  tables, error codes, room options. 85 tests, lint clean.

---

## 1. Current State

| File | Lines | Role | Health |
|---|---|---|---|
| `poker.js` | 614 | Game engine: `Table`, `Player`, deck, hand evaluator | Partially built; several confirmed bugs; some dead code |
| `server.js` | 211 | Socket.io relay: forwards dealer-driven events between sockets | Mostly relaying; almost no game logic, validation, or state |
| `client/client.js` | 280 | Imperative DOM UI, nested-callback dealer buttons | Works for the happy path only; Fold is the only action |
| `html/index.html` | 59 | Static page | Pot display commented out; no seat/board layout |
| `test.js` | 182 | Ad-hoc simulation script (10k random rounds), mostly commented-out probes | Not a test suite; no assertions; not wired to `npm test` |
| `package.json` | — | Deps + broken `test` script | Dead deps; `cors` required but not declared |

### How the game works today
- One socket becomes "dealer" client-side and emits `deal` / `flop` / `turn` / `river` /
  `result` / `end hand`. **Any** connected socket can emit these — there is no
  authorization; the server blindly applies them to whatever table that connection last
  joined (per-connection closure vars `p` and `t`).
- `Table.blinds()`, `Table.bets()`, `Table.payouts()`, and `Table.checkEnd()` are
  **never called by the server at all**. Only `test.js` exercises them.
- The only player action wired end-to-end is **Fold**. There is no check / call / raise /
  all-in anywhere: `validActions()` is dead, `createPlayerButtons()` builds a single Fold
  button, and the server's only action handler is `socket.on("fold")`.
- Because `bets()`/`payouts()` never run server-side, **chips and pots are decorative** —
  a player's chips never change during a real session.

---

## 2. Confirmed Bugs (from analysis, reproduced 2026-12-11)

### Engine (`poker.js`)
1. **Crash: hand ends before the flop.** If everyone folds pre-flop, the surviving
   player has 2 hole cards and `this.cards` is empty. `getCombos` returns `[]`,
   `bestRank` yields `undefined`, and `result()` throws
   (`TypeError: Cannot read properties of undefined`) at `bestRank` line ~562.
   This is the *most common* hand ending in real poker.
2. **Winner-index misalignment.** `result()` skips players with empty hands when
   building `this.best`, but `payouts()` and the winner-name lookup index
   `this.players[this.winner[1][j]]`. Any skipped player shifts every index — wrong
   winner gets the chips (and the name).
3. **`blinds()` posts to the wrong players.** `(button + len - 2) % len` places
   SB at button−2 and BB at button−1. Correct is button+1 / button+2 (mod len).
   Only coincidentally right for 2–3 player tables.
4. **`validActions()`** sets the *strings* `"false"` instead of booleans, and disables
   `check` when `wager === potMin` (`<=` should be `<` — a matched player can check).
5. **`leave()` doesn't shift the button.** When a non-dealer *before* the button
   leaves, `this.button` keeps its stale index and points at the wrong player.
6. **`switchSeats()` with an unknown id** (`findIndex` → −1) writes `players[-1]`,
   silently dropping a real player from the array.
7. **`payouts()` only pays when `stage === 4`.** If a round ended earlier, the pot is
   never awarded and the next `reset()` discards it (chips destroyed).
8. **Sidepots are fake.** `this.sidepot` is written but never read; `payouts()` splits
   the entire pot among winners, so an all-in for less than the pot can win chips
   they never contributed.
9. **`bets()` is bot/testing code living in the engine**: `crypto.randomInt(0, 3)`
   makes players fold for free ~⅓ of the time (marked "TESTING" but live).
10. Minor: `nextRound()` → `% 0` = `NaN` button when the table empties; `blinds()`
    calls `leave()` for short-stacked players and then continues with **no blinds
    posted**; typo `"forefeited"`; `rankHand` kicker comparison is sum-based
    (approximate tiebreakers).

### Server (`server.js`)
11. **No authorization**: any socket can drive `deal`/`flop`/`result`/`end hand` for
    any table; `fold` is applied to whichever player last joined that connection.
12. **`SESSIONS` grows without bound** — duplicates on reconnect, entries removed only
    on explicit leave; `switch seat` does `SESSIONS.find(...).id` unguarded (crashes
    on unknown name).
13. **`updatePlayerList` emits globally** (`io.emit`) — every table sees every other
    table's roster.
14. `socket.onAny` logs every event at info level (noise); `require("cors")` is not in
    `package.json`; dead deps: `request`, `config`, `uglify-es`, `serve-favicon`.

### Client (`client.js`)
15. `socket.on("cards")`: `APP.table.cards.concat(cards)` — result discarded (bug).
16. Message rendering uses `innerHTML` — player names are an **XSS vector**.
17. Dealer buttons are a nested-callback pyramid; state lives in the DOM, not a model.
18. No pot display, no per-seat chip/bet display, no action UI beyond Fold.
19. `e.keyCode` (deprecated), `window.msCrypto` fallback, commented-out cookie code.

---

## 3. Dead / Garbage Code Inventory

Delete or rebuild (verify each against git history before removing):

- `poker.js`: `validActions`, `Player.check`, `Player.action` state machine (only
  `"allin"` ever set), `this.sidepot`, `this.chips` fractional carry-over + the
  `"forefeited"` pot entry, `checkEnd`, the `bets()` random-wager block,
  `handRanks` "Fold" entry duplication, large commented-out `console.log` blocks.
- `server.js`: commented `init` timer, commented `NODE_ENV` minify line, `onAny` logger,
  duplicate `leave`/`disconnect` bodies.
- `client.js`: `showCards` peek toggle (no cost/meaning), cookie helpers, `onAny`,
  `pad`/timestamp helpers fold into a logger module.
- `html/index.html`: commented-out `#pot` div.
- `test.js`: ~130 lines of commented-out probes → becomes real tests.
- `package.json`: `request`, `config`, `uglify-es`, `serve-favicon` (unused or
  replaceable); declare `cors`; add `devDependencies` for test/lint tooling.

---

## 4. Target Architecture

```
├── engine/                 # pure, zero-dependency, fully tested
│   ├── deck.js             #   shuffle, draw, burn
│   ├── evaluator.js        #   7-choose-5 ranker (pure fns, exported)
│   ├── pots.js             #   side-pot builder from wager ladder
│   ├── betting.js          #   betting round state machine (turn order, actions)
│   └── table.js            #   game state machine + chip conservation invariant
├── server/
│   ├── server.js           #   express + socket.io bootstrap, static serving
│   ├── lobby.js            #   table registry, create/join/leave
│   ├── connection.js       #   socket ↔ player binding, auth, reconnection
│   └── handlers.js         #   validated event handlers (one per protocol msg)
├── client/
│   ├── state.js            #   single mutable state snapshot from server events
│   ├── render.js           #   render(state) — pure DOM diffing, no logic
│   └── actions.js          #   user intents → socket.emit
└── test/
    ├── evaluator.test.js
    ├── betting.test.js
    ├── table.test.js       #   incl. chip-conservation property tests
    └── protocol.test.js    #   server integration via socket.io-client
```

Design rules:
- **Server-authoritative.** The engine owns all state; clients render snapshots and
  emit *intents* (`action`, `sit`, `stand`). No client ever advances the game directly.
- **One event bus per table**, full-state sync: after every transition the server emits
  a sanitized `state` payload (each player's hole cards revealed only to its owner).
  Clients stop incrementally patching (`"cards"`, `"hand"`, `"winner"` events merge away).
- **Engine is pure JS, no I/O** — deterministic given a seeded RNG, so every bug above
  is unit-testable and every hand replayable.

---

## 5. Phased Plan

### Phase 0 — Baseline & guardrails (½ day)
- Add `npm test` (node:test), `npm run lint` (eslint), wire into a tiny CI script.
- Characterization tests: pin *current* engine behavior (including the bugs) so the
  refactor is provably behavior-preserving where intended.
- Fix packaging: declare `cors`, drop dead deps, replace `test.js` script.

### Phase 1 — Fix the engine (1–2 days)
- Extract pure modules (`deck`, `evaluator`) from `poker.js`; export
  `rankHand` / `bestRank` / `getCombos` for testing.
- Fix bugs #1–#10 above, each with a regression test:
  - pre-flop fold-out showdown path,
  - winner indices → store player *references* (or ids) in `best`/`winner`, never
    positional indices,
  - blind positions, `validActions` types + check logic, button shift on `leave`,
    `switchSeats` guards,
  - delete `bets()` random-bot code (moved to Phase 2 betting engine),
  - chip-conservation **invariant test**: `Σ player.chips + Σ pot + carried === Σ buy-ins`
    after every transition, over thousands of seeded random rounds.
- Decide payout model: exact sidepots (recommended) and the fractional-chip remainder
  rule (e.g. odd chip to first winner left of button).

### Phase 2 — Betting engine (2–3 days)
- Real betting state machine in `engine/betting.js`:
  - turn order (preflop starts left of BB, postflop left of BB... standard rules,
    heads-up rules included),
  - actions: `fold | check | call | raise-to | all-in`, with legal-action generation
    (replacing `validActions`),
  - min-raise rules, acted-once-around detection, break when
    `playersRemaining ≤ 1` or all remaining are all-in and matched,
  - side-pot construction from the wager ladder (`engine/pots.js`),
  - showdown: award each pot independently; folded players excluded.
- Street advancement (`deal → flop → turn → river → showdown → payout`) driven by
  the engine, not by dealer clicks.

### Phase 3 — Server: state machine + protocol (2–3 days)
- Table lifecycle: `waiting (≥2 seated) → hand in progress → payout → waiting`.
  Auto-start when enough players seated; auto-advance streets after all acted.
- Session model: stable `playerId` (already in client `sessionStorage`), reconnect
  resumes seat; `SESSIONS` deduped and bounded; per-table rooms (fix global emit).
- Authorization: only the dealer (or timeout fallback) may start/end hands; only the
  in-turn player's actions apply; every handler validates payload.
- Protocol v1 (JSON, versioned):
  - client→server: `join`, `leave`, `sit`, `action`, `chat?`
  - server→client: `state` (sanitized snapshot), `event` (log lines: wins, shows),
    `error`
- Action timer (e.g. 30s → check/fold) so disconnected players don't stall tables.
- Replace `test.js` simulation with seeded engine replays + a socket.io-client
  integration test (two fake clients play a full hand).

### Phase 4 — Client rebuild (2–3 days)
- `state.js` holds the latest snapshot; `render(state)` redraws seats, board, pot,
  chips, and the acting player's legal action buttons (fold/check/call/raise slider).
- Remove dealer-button pyramid: the dealer gets a "start hand" control only while
  waiting; everything else is server-driven.
- Fix XSS (`textContent`), show pots per seat, reveal hole cards on showdown,
  message log with severities.
- Keep vanilla JS + socket.io (no framework) unless scope grows; CSS stays.

### Phase 5 — Quality pass (1 day)
- Property/fuzz test: N seeded rounds × random actions, assert chip conservation,
  no crashes, valid winner in every pot.
- Docs: `README.md` (architecture, protocol table, how to run/test).
- Lint clean, dead-code sweep against §3, remove `onAny` logging or gate behind
  `DEBUG` env var.
- Optional: persistence (chip stacks across reconnects), spectator mode, multiple
  tables in the lobby UI.

---

## 6. Suggested Order of Attack (single-developer quick track)

1. Phase 0 + Phase 1 together (tests first, then fixes) — the engine becomes trustworthy.
2. Phase 2 betting engine with unit tests per rule (turn order, sidepots, showdown).
3. Phase 3 protocol + state machine; delete relay-only server code as handlers replace it.
4. Phase 4 client; Phase 5 polish.

Each phase ends green (`npm test`, `npm run lint`) and leaves the app runnable.

## 7. Open Decisions

- ~~**Payout remainder rule**~~ — decided: exact sidepots, odd chips to the first
  winner left of the button (implemented in Phase 2).
- ~~**Table model**~~ — decided: lobby of named tables (phase 3): the server keeps
  a registry, `join` takes a table name, default "House Table".
- ~~**Raise granularity**~~ — decided: pot-size presets (½/¾/Pot) plus a free
  slider, shipped in the Phase 5 quality pass.
- ~~**Blinds structure**~~ — decided: per-table config with 10/25 defaults,
  shipped in the Phase 5 quality pass. Escalating blinds per level remain
  an open candidate (see NOTES.md).
- ~~**Heads-up specifics**~~ — implemented and tested in Phase 2 (button posts SB,
  button acts first preflop, other player acts first postflop).