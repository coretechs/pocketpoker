# AGENTS.md — bootstrapping a new agent

The single onboarding file for this repo. Everything else is reference or
history: **README.md** is the spec (wire protocol v1, game rules, room
options — update it whenever the protocol or rules change), and **git log**
is the per-change record (commit messages are detailed paragraphs; dig
there for nuance on any past issue). `plans/` holds in-flight plans only —
a shipped plan gets deleted, its story lives in the commit.

## What this is

A server-authoritative multiplayer Texas Hold'em game over socket.io: a
pure-JS engine, an express/socket.io server, a vanilla-JS client, a jsdom
test suite that plays thousands of hands, and a password-gated `/admin`
back office. Node >= 26.15.

## Commands

```sh
npm install
npm start           # http://localhost:8442 (PORT env to change)
npm test            # node --test test/ — expect green (291 tests at time of writing)
npm run lint        # eslint — must stay clean
DEBUG=1 npm start   # engine + socket tracing on stdout
```

## Map

```
poker.js            game state machine: Table/Player, streets, payouts
tables.json         the default tables' seed config (committed): the home
                    table and the two risers — the lobby seeds itself from
                    it at boot; a seed, not a journal
engine/             pure, zero I/O, zero deps: deck, evaluator, pots, betting, rng
server/             server.js (bootstrap), lobby.js (rooms, timers, snapshots,
                    hand recording, lobby presence, the tables.json seed), connection.js (sessions, reconnect
                    grace), handlers.js (protocol v1), ledger.js (admin chip
                    history — the persisted files' first), history.js
                    (settled hands — the second), bank.js (the players'
                    balances — the third), replay.js (a recorded hand re-run
                    on a fresh table), admin.js (password gate, roster, overrides)
client/             main.js, state.js, render.js (signature-keyed DOM, no
                    logic), actions.js (intents → emit, offline queue), admin.js
css/ base.css (tokens, linked first), client.css, admin.css
html/               index.html, admin.html
images/             the 52 card faces, the house chip (logo.svg), favicon
test/               engine units, sims, lobby/ledger/history/bank/replay
                    units, protocol + persistence suites over real sockets,
                    jsdom client/admin
```

Design rules: the engine owns all state (clients render snapshots, emit
intents, never advance the game); one sanitized full-state `state` snapshot
per table after every transition (hole cards to their owner only); chip
conservation — Σ chips + Σ wagers + Σ pot is constant through a hand,
asserted after every action in the sims; the default tables seed from the
committed `tables.json` — no table is hard coded — and the home table is the
entry the file flags `home` (`lobby.homeName`; with none flagged, the first
entry) and the join falls back to; the file's tables are the boot's seed, not
the run's, so the admin's close and delete refuse every one of them (the home
with `home`, the rest with `default`) — a room outlives its players, only the
create line's tables are ever taken down, and an emptied escalating table
resets to its opening blinds until the first fresh hand. Stacks live
in the run; the players' off-table money lives in the bank (`bank.json`, one
balance per account id): a seat buys in at `min(balance, 1000)` debited from
the bank, every seat removal credits the stack back, the admin's delete and
the server's close cash the seated out before the room (or the server) goes
away, and a first-time player is granted a fresh 1000 the first the bank is
read for them — grants in = Σ balances + Σ stacks at rest, the money
conserved. The pair
(name, password) is the login and lives in the browser's `localStorage`; the
account's id — the sha256 of the NUL-separated pair — is derived server-side
on every join and browse, stored nowhere, and remembered by the client as
`playerId`. Three gitignored files persist — the ledger (`ledger.json`, admin
chip changes), the settled hands' history (`history.json`, one replayable
record per hand), and the bank (`bank.json`, one balance per player) —
beside the committed `tables.json` the default tables seed from: a seed, not
a journal — admin-made tables live and die within the run, and the file's
tables return on the next boot.

## Conventions

- **Style**: tabs; CommonJS in `engine/`, `server/`, `test/`; ES modules in
  `client/`. Lint must stay clean. Comment voice: why-comments, terse,
  matching the neighbours — extend a block's comment when the arithmetic
  behind it changes.
- **A protocol change is a three-body change**: `handlers.js` + the README
  protocol tables + a pin in the protocol/persistence suites.
- **Every task closes green**: `npm test` and `npm run lint`, both clean.
- **Multi-seat testing** wants separate browsers, profiles, or an incognito
  window — two windows of one browser share one identity, so the second
  connection replaces the first (`replaced` push, window steps back to the
  lobby).
- **Visual/layout changes are probe-first** (house style): write a headless
  Chromium probe against the live server (probe scripts live outside the
  repo, under `/tmp/opencode/`), confirm it *fails* against the unfixed
  code with the predicted figures, fix, confirm it passes, record the
  figures in the commit.

## Workflow (user preferences)

- **Always commit** when a task's work is done — working tree clean
  afterwards.
- **Never push** unless the user explicitly says to push.
- Commit messages: `area: summary.` in the style of the existing log — one
  detailed paragraph covering what changed and why (code areas comma-joined:
  `server, client, css: …`; docs-only commits say `docs:`).
- Update the README in the same commit as any wire, rule, or file-shape
  change it documents.

## Gotchas worth remembering

These cost debugging time; don't "simplify" them away.

1. **`Table.stand()` does not evaluate the street.** Its contract: repair
   indices/button, push the leaver's wagers as dead money — the *caller*
   (`lobby.standUp`) then calls `evaluateStreet()`. Make stand()
   self-evaluating only after checking the double-evaluation paths.
2. **`payouts()`'s `potTotal !== committed` adjustment is the dead-money
   path**, not fractional-chip residue: a mid-hand stand leaves the leaver's
   wagers in the pot while they're gone from `entries`. Removing it silently
   eats the dead money (the stand/leave protocol tests catch it).
3. **`Betting`'s constructor skips dead lead seats** — a postflop street
   starting on a folded/shoved player would stall on someone `canAct`
   rejects. Preflop lead is the seat after the big blind, postflop
   `button+1`; both nominal, the real lead may pass on.
4. **The sims' `random` strategy never folds** (raise/call/check only). If
   you extend the strategies, keep at least one that folds aggressively.
5. **The client test harness**: each test builds a fresh jsdom from the real
   `html/index.html` and re-imports `client/render.js` with a cache-busting
   `?v=N`; `state.js`/`actions.js` stay cached and share one `STATE` — reset
   it via `reset()`. The harness must register `onChange(render)` or
   `notify()` renders nothing. `actions.js` binds one fake socket via
   `global.io` on first import; `fake.sent` records emitted intents.
6. **Chip conservation** (see Design rules) is the first tripwire for any
   engine change — the sims assert it after every action.
7. **Identity and staleness**: the stored `tableName` can go stale — a page
   closed onto a table since deleted resumes onto a name the registry does
   not know — so the join handler resolves against the registry and falls
   back to the home table: a join never births a room. The admin page's
   `adminPassword` deliberately stays in `sessionStorage`.
8. **`joinPlayer` refuses a seated rename onto another player's name**: the
   engine's blinds eviction leaves *by name*, so two players under one name
   would evict the wrong seat.
9. **`close()` halts the lobby**: `srv.close()` runs `Lobby.halt()` (every
   room's start/turn/result timers) and `Sessions.clearGrace()` (every grace
   timer) — and `halt()` first cashes every seated stack out to the bank,
   the wealth riding across the restart (mid-hand wagers ride the dying hand
   as dead money ever did). Left running, a shut-down room keeps cycling
   hands behind the closed door. **The bare boot's exit rides it**: the
   `require.main` branch registers SIGINT, SIGTERM, and SIGHUP onto
   `srv.close()` (the second signal escapes a hung close at once — close()'s
   synchronous first half, io + halt + grace, lands the credit before
   `server.close` waits on connections, so the escape is safe on the money).
   A signal that skipped close() was the zeroing bug: the buy-in's debit
   already saved, the seated stacks' credits lost with the process, and
   every seated player's balance left at its post-seat figure. Don't move
   the halt out of `close()`, and don't let the signals skip it.
10. **The seat quadrant is a body-level section**, a three-column grid
    between `#player` and `#footer` — one home on every layout. Don't
    reintroduce `matchMedia` reparenting or nest it under `#main`. `renderSeats`
    toggles the section's `hidden` while there is no snapshot, and `.seat`
    carries `position: relative` — the winner's floating title anchors to
    its box only through that.
11. **`appendChild` of a connected node restarts its CSS animation**:
    `renderSeats` inserts a row only when its slot is wrong
    (`insertBefore` at the index); rows in place are untouched. "Just
    appendChild to keep the order" looks equivalent and isn't.
12. **`pot.shares` is index-aligned with `pot.winners`**: `resultText` sums
    `shares[i]` into `winners[i]` across pots. Reorder either list in
    `payouts()` and the result text silently misattributes the split.
13. **The auto-start countdown belongs to the seat, not the room**: the
    disconnect handler cancels it only when the dropping session holds a live
    seat — a spectator's or sitter's drop moves nothing the start gate waits
    on, and a seatless cancel would freeze a startable table on "waiting"
    forever. Symmetrically, `Lobby.remove` evicts each swept socket out of
    the dead room with its session, or a ghost collects a re-created
    table's log lines under the same name.
14. **`state.js` and `actions.js` import each other, on purpose**: the
    offline intent queue lives in `actions.js`, but the seat's departures
    (`clearSeat`, `replaced`, `table-gone`) live in `state.js` — and
    `clearPending` rides an import to reach them. The cycle resolves only
    because both sides call each other's bindings from inside functions,
    never at module evaluation; a top-level call across the pair breaks the
    boot with a TDZ error. If the queue outgrows `actions.js`, move it to
    its own module rather than leaning harder on the cycle.
15. **CSS traps that remain**: `:has()` counts its argument's specificity,
    so a `:has` hook outranks a plain rule that would otherwise win on
    source order; a flex row needs `min-width: 0` or its automatic minimum
    is its text's full width (a long table name shoves the header past the
    viewport); the chat window's `100dvh − 610px` is the compressed
    stack's *measured* budget, not a round number — retune it with
    the probe when the stack above the chat changes shape.
16. **A detached `node --test` child can spin forever, and `timeout` does
    not always catch it**: default isolation runs each test file as a child,
    so `timeout` kills the runner and orphans the spinning child (it has OOMed
    this box before). After a misbehaving targeted check, look for orphans
    with `pgrep -f "node --test"` and kill by pid; prefer
    `--test-isolation=none` for differential runs.
17. **express 5's path-to-regexp v8**: `*` routes need a name (e.g.
    `/*splat`) if new catch-all routes are ever added.
18. **The pair *is* the account**: the id is the sha256 hex of the NUL-
    separated name and password, derived server-side on every `join` and
    browse (`handlers.js`'s `accountId`) and stored nowhere — nothing about
    the password reaches the disk, and there is no check to fail. A wrong
    password isn't wrong, it's another account: a different id under the same
    name, refused only where the name sits — the per-table `name-taken` guard
    is what stands between two accounts under one name. The bank's opaque
    keying means its units and movements ride the new key untouched, and the
    client's stored `playerId` is the account's id now: the sign-out clears
    it with the pair.
19. **The home table is a file entry, not a constant**: `HOME_TABLE` is gone —
    the home table is the `tables.json` entry flagged `home` (`lobby.homeName`;
    with none flagged, the first entry). The join handler's fallback, the
    registry's `home` row flag, and the home's close/delete refusals all ride
    `lobby.homeName` (the rest of the seed's refusals ride `lobby.seedNames` —
    the close and delete refuse every tables.json table, `default` for the
    non-home ones), and a file that seeds nothing leaves it null — a join
    with no table then answers the `no-table` error rather than stranding a
    session. The create line's and the file entries' validation is one word
    (`parseTableConfig`), so a payload and a file entry are judged by the same
    rules; the file is the boot's seed, not a journal — admin-made and
    admin-deleted tables live within the run.

## Backlog (open)

- **Replays / hand history — the rest of it**: the foundation shipped —
  every room born seeded (`Table.seed`, the admin's `seed` at the create
  line riding `adminTables` alone), each settled hand recorded to
  `history.json` (the HistoryStore beside the ledger: capped newest-500,
  atomic rename), and `replayHand` re-running a record on a fresh table,
  reachable over the wire via `adminHistory` and `adminReplayHand`. What
  remains open is the page's side: a history section on `/admin` listing
  the settled hands, and a step-through viewer that plays a record's event
  stream street by street.
- **Ban list**: a persisted list of banned players checked in the `join`
  handler and managed from `/admin`. The key needs deciding — the account's
  derived id survives a rename only while the pair does (a new password is a
  new account, and a ban rides neither), names are what the engine's eviction
  paths use, and a determined player controls neither. Persistence belongs
  beside `ledger.json` (a JSON file, the same shape of store). `adminKick` is
  the shipped immediate counterpart (clears the seat now, the rejoin stays
  open); the ban would be the standing refusal.
- **The password — the rest of it**: shipped — the pair is the login
  identity and the id: name and password stored in the browser, the account's
  id the sha256 of the pair derived server-side on every join and browse and
  stored nowhere, the session, the seat, and the bank keying on it, and the
  pin system (pins.js, pins.json, the claim-once registry) gone whole. What
  remains open: no lost-password remedy (a lost password is a new account —
  the old name's bank orphaned behind the other id; an admin id-handoff or a
  name migration would be the remedy), and the ban list keying off the
  now-derived identity.
