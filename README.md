# Pocket Poker

A server-authoritative, multiplayer Texas Hold'em game over WebSockets. Vanilla
JS client, pure-JS engine, real betting with side pots, and a test suite that
plays thousands of hands.

## Run it

```sh
npm install
npm start          # serves on http://localhost:8442 (PORT env to change)
```

Open the URL in two or more browser windows. The first visit lands on the
title page — the house chip, the name-and-password prompt, and the Play button:
the login. The pair *is* the account: nothing about the password is stored
anywhere, and the server derives the account's id from the pair — so a wrong
password isn't wrong, it's another account. The pair is stored in the browser
and asked once; every visit after opens straight through, to the lobby or
onto the seat a stored table resumes, and the gate rises only while the pair
is incomplete. Behind the gate, a lobby lists every open table with its players and
blinds — the default tables seed from the committed `tables.json` (the
static "House Table" home, a "5-Minute Blind Rise", and a "10-Round Blind
Rise"), are on offer from the server's first moment, and no removal path
takes the home one down — beside a column of the players
connected right now, by the table each holds, the browsers holding the lobby
screen reading "in the lobby" beside them, and the player's bank figure
above them ("Your bank: N chips").
An escalating table's row cues
its schedule beside the blinds ("↑2 rounds", "↑5 minutes"). Pick one, or
watch one from the sidelines with Spec. A
password-protected table's row carries a padlock, and joining it asks for
the password — set when the admin opens the table; a session already at the
table resumes without it. Two windows that
pick the same table sit down together, and "Leave" returns
to the multi-table view — the login's name stays; leaving a table is not
signing out. The header's **Log out** is: it stands the seat up, forgets
the name and its password — and the id the pair derived — and raises the
gate again over an empty prompt. The
dealer (button holder) starts each hand, or the
table auto-starts after a grace period. Blinds default to 10/25 and are
configurable per table, including an escalating schedule — a list of levels
that climb every N hands or every N minutes; the admin's back office opens
tables with them. A seat's buy-in is the player's own pick from the bank —
the lobby asks how many chips to bring, up to the whole balance, drawn from
the persisted per-player balance described below.

The identity (name, password, table) lives in the browser's `localStorage`,
so the player is one player across tabs and restarts. The pair is the
account: the server derives its id — the sha256 of the NUL-separated pair —
on every join and browse and stores nothing, and the client remembers the
id as `playerId`, the key the session, the seat, and the bank all ride. The
same pair on any browser is the same account; a different password under the
same name is a different one. The bank's balance follows the id: joining a
table asks how many chips to bring, the seat opening at the asked amount
(clamped to the balance; an unasked seat takes the 1000 default), a
cash-out credits the stack back, and a first-time player is granted a fresh
1000 the first the bank is read for them. The Log out
button forgets the login — the name, its password, the derived id, and the
table — the account and the browser's key being one now. Two windows of the same browser therefore share one identity —
the second connection replaces the first, and the stepped-aside window
returns to the lobby — so playing several seats on one machine wants separate
browsers, profiles, or an incognito window.

`/admin` (linked in the header) is the password-protected back office: the
live roster of every seated player — a busted one keeps its seat, flagged as
sitting out — and the lobby browsers beside them, their rows carrying the
bank's balance and none of the seat-side actions, with Sit out buttons and a
Kick that takes a player off the table
now. The bank section carries the admin's one chip edit — every account's
balance, set outright, the stacks on the felt riding untouched until the
next buy-in — beside a table panel
(create a table with its blinds, an escalating schedule, or a join password,
force-start a hand, close empty tables, or delete one seated or not — the
home table refuses both), an
announcement line
that reaches every table's log, the session view with each disconnected
seat's grace countdown and its End now button (a live session's row carries
the Kick instead), the ledger of every admin chip change — and a Reset all
button that returns every live stack to the 1000-chip buy-in, the walk
riding the ledger. The password comes from `ADMIN_PASSWORD` (default `admin`):
`ADMIN_PASSWORD=s3cret npm start`.

## Test & lint

```sh
npm test           # node --test test/ — engine units, simulations, sockets, jsdom client
npm run lint       # eslint, must stay clean
DEBUG=1 npm start  # engine + socket tracing on stdout
```

## Architecture

```
├── poker.js               game state machine: Table/Player, streets, payouts
├── engine/                pure, zero-dependency, fully tested
│   ├── deck.js            shuffle, draw
│   ├── evaluator.js       7-choose-5 hand ranker
│   ├── pots.js            side-pot builder from commitment totals
│   ├── betting.js         one street's betting round (turn order, actions)
│   └── rng.js             RNG sources: crypto default, seeded mulberry32
├── server/
│   ├── server.js          express + socket.io bootstrap, static serving
│   ├── lobby.js           table registry (seeded from tables.json), room lifecycle, timers, snapshots
│   ├── connection.js      socket ↔ player sessions, reconnect, grace period
│   ├── ledger.js          the admin's chip ledger (JSON, one entry per admin chip change)
│   ├── history.js         the settled hand history (JSON, one entry per settled hand)
│   ├── bank.js            the players' bank (JSON, one entry per player — the persisted balance)
│   ├── replay.js          re-run one recorded hand on a fresh table (pure, no I/O)
│   ├── handlers.js        protocol v1: validated handlers, one per message
│   └── admin.js           admin back office: throttled password gate, roster, bank edits
├── client/
│   ├── main.js            entry: identity, subscriptions, timer tick
│   ├── state.js           the latest snapshot + event log
│   ├── render.js          render(state): signature-keyed DOM updates, no logic
│   ├── actions.js         user intents → socket.emit, ack failures → log
│   └── admin.js           the /admin page: gate, keyed roster rows, overrides
├── test/
│   ├── evaluator.test.js  hand ranking units
│   ├── betting.test.js    turn order, min-raises, short shoves units
│   ├── pots.test.js       side-pot construction units
│   ├── rng.test.js        seeded RNG determinism, deck shuffle
│   ├── table.test.js      table flow, payouts, stands
│   ├── lobby.test.js      lobby registry, per-room blinds, snapshots
│   ├── ledger.test.js     the ledger store's edge cases
│   ├── history.test.js    the history store's edge cases
│   ├── bank.test.js       the bank store's edge cases
│   ├── replay.test.js     the recorded hand re-run, over real TableRooms
│   ├── persistence.test.js the ledger, the history, and the bank surviving server restarts, over sockets
│   ├── simulation.test.js 300-round property sims (chip conservation, valid pots)
│   ├── protocol.test.js   socket-level integration against a booted server
│   ├── client.test.js     client modules under jsdom
│   └── admin.test.js      the /admin page under jsdom
├── css/
│   ├── base.css           shared shell + design tokens (linked first)
│   ├── client.css         the game page, sectioned by what it draws
│   └── admin.css          the back office
├── html/                  index.html (the page) + admin.html (back office)
├── tables.json            the default tables' seed config (committed — the lobby seeds itself from it)
└── images/                card faces and backs, the favicon — served as-is
```

Design rules:

- **Server-authoritative.** The engine owns all state; clients render
  snapshots and emit intents. No client ever advances the game directly.
- **One event bus per table, full-state sync.** After every transition the
  server emits a sanitized `state` snapshot: hole cards go to their owner
  only, legal actions to the actor only, everyone else gets card backs.
- **The engine is pure JS.** `engine/` has no I/O; `poker.js` owns chips and
  the chip-conservation invariant (Σ chips + Σ wagers + Σ pot stays constant
  through every hand — asserted after every action in the simulations).
- **The bank is the players' off-table money — and the admin's only chip
  edit.** Chips are a per-player global
  balance (`bank.json`, keyed by the account's derived id), following the player across
  tables, sessions, and restarts while the stacks live in the run: joining asks how many
  chips to bring, the seat opening at the asked amount clamped to the balance
  (an unasked seat takes the 1000 default; a first-time
  player is granted a fresh 1000 the first the bank is read for them), every
  seat removal credits the stack back, the admin's delete cashes its seated
  players out before the sweep, and a server close cashes every seated stack
  out on the way down (the bare boot's SIGINT, SIGTERM, and SIGHUP ride it)
  — the system's whole money is then conserved: grants in
  = Σ bank balances + Σ seated stacks. The bank is optional as the ledger's:
  a lobby without one buys in at the default, as ever.

## Game rules

- Texas Hold'em, 2–9 players per named table: the
  seat ring holds nine, and a full table refuses fresh joiners with
  `table-full` (a seated player resuming their seat, and spectators, always
  get through). **A table outlives its players**: the last one leaving or
  standing leaves the room in place for the next joiner, and only the admin's
  close and delete take a room down. The **default tables seed from the
  committed `tables.json`** — no table is hard coded: the static "House
  Table", plus a "5-Minute Blind Rise" and a "10-Round Blind Rise" climbing
  the eight-pair schedule 10/25 → 100/200 every 5 minutes / every 10 hands.
  The entry the file flags `home` (with none flagged, the first entry) is the
  **home table**: the join's fallback, and the seed's first name. The file's
  tables refuse the admin's close and delete alike — the home with `home`,
  the rest with `default` — because the file is the boot's seed, not the
  run's: only the tables the create line opens are ever taken down. Tables
  are born only from the admin's create
  line and the file's seed: a join
  naming a table the registry does not know (a page reloaded onto a table
  since deleted, its stored name stale) falls back to the home table instead.
- Blinds 10/25 by default; each table takes its blinds from the lobby
  options (`smallBlind`/`bigBlind`), overridable per room. A table may
  instead carry a **levels schedule** — `"10/25, 15/30, 20/40"` — whose
  first pair opens it, climbing on a trigger: every N hands
  (`{ unit: "rounds", every }`) or every N minutes of wall clock since the
  room was born (`{ unit: "minutes", every }`, whole minutes by default).
  The rise lands with the next hand and is logged; the start gate re-checks
  at the new blinds, so a seat short of the new big blind sits out at the
  rise (the seat, the chips, and the session stay), and a rise that drops
  the live count below two holds the hand. The last level holds. An
  emptied table resets to the opening pair — the hand count zeroes with it,
  and a minutes table's wall clock re-zeros — and holds there until the
  first fresh hand deals. Heads-up: the button posts the small blind and
  acts first preflop; the other player acts first postflop.
- A table may carry a **join password**, set when the admin opens it. The
  lobby's row shows a padlock, and a fresh join — seat or watch — is asked
  for the password: `password-required` for a missing one, `bad-password`
  for a wrong one. A session already bound to the table (the reconnect, the
  moved window) resumes without it; the
  registry carries the `locked` flag and never the password, and the client
  keeps the password in memory only.
- Actions: fold, check, call, raise-to, all-in. Min-raise rules with reopen
  semantics; short all-ins don't reopen the action.
- Exact side pots from commitment totals; folded money is dead and joins the
  pot below; odd chips go to the first winner left of the button.
- A seated player may **sit out** (the `away` intent, the **Sit out** toggle):
  the seat, the chips, and the session all stay. The start gate counts the
  live seats alone; a sitting-out seat posts no blind and draws no hand —
  the blinds post to the live seats beside it, heads-up shape and all.
  Mid-hand the toggle out folds the live hand at once; the way back deals
  with the next hand.
- At a contested showdown every live hand is revealed to the table. An
  uncontested win (everyone else folded) reveals nobody: the winner gets a
  **Show** button — the `show` intent puts their hand up for the table,
  once, until the next hand begins. The payouts are settled regardless.
- Room lifecycle: `waiting → inhand → showdown → waiting`. The dealer starts
  hands, or the table auto-starts (`startMs`); each turn has an action timer
  (`turnMs`, timeout checks if it can, else folds); results hold for
  `resultMs`; a disconnected seat is held for `graceMs`, then stood (mid-hand
  street wagers become dead money, indices repaired). A hand never deals to a
  disconnected seat: the start — dealer, auto-start timer, or admin
  force-start — waits for every live seat, and the waiting table names the
  seat it waits for (the dealer's Start control steps aside with the held
  seat); the armed auto-start dies only when the gate stops holding — a live
  seat's disconnect, stand, or sit-out — and a spectator leaving changes
  nothing the gate waits on.
- A player who busts keeps their seat: a hand start sits the short stack out
  (the `away` flag), and the seat stays — on the roster, in the snapshots —
  until the stack covers the big blind again and the player toggles back in.
  An admin top-up lands on the seated stack and syncs live, but does not
  un-sit the seat on its own.

## Protocol v1

JSON messages over socket.io; every client→server message is answered through
the socket.io ack.

### client → server

| message   | payload                          | notes |
|-----------|----------------------------------|-------|
| `joinLobby` | `{}`                           | asks for the table registry; aliased by `listTables` |
| `listTables` | `{ name?, accountPassword? }` | same registry request: `{ ok, tables, players, bank, id }` — the connected players ride the ack beside the registry, and a pair-bearing browse notes the socket as a lobby browser (the row reading `lobby`, an anonymous one noting nobody); the pair's derived `id` rides it too (null when the payload carries no pair), and `bank` the asker's balance in chips derives from the same pair (the read's lazy grant mints a first-time player's entry; a bankless server or an unnamed browse answers `null`) |
| `join`    | `{ name, accountPassword, tableName?, spectator?, password?, chips? }` | seats (or resumes) the player; the pair *is* the account — the id is the sha256 hex of the NUL-separated name and password, derived server-side on every join and stored nowhere, so a wrong password isn't wrong, it's another account (the per-table `name-taken` guard still refuses the second one wherever the name sits); `spectator: true` joins as a watcher with no seat; the default table is the home table (the `tables.json` seed's flagged entry); an unknown table name falls back to the home table — a join never opens one; a lobby that seeded no tables answers `no-table`; a locked table asks a fresh joiner for its `password` — a session already bound to the table resumes without it. `chips` is the fresh seat's buy-in — the chips the player chose to bring from the bank (the lobby's prompt): the seat opens at `min(chips, balance)`, a junk ask (non-integer, negative) answers `bad-payload`, and a resume rides no buy-in (the held seat keeps its stack; an unasked fresh seat takes the 1000 default). The ack carries `id` — the pair's derived id — and `bank`: the balance after the join's movements (the fresh seat's buy-in debited, a spectator's grant granted) |
| `leave`   | `{}`                             | stands the player and records their cash-out stack — the stack rides the bank's balance; mid-hand wagers become dead money. The ack carries `bank`: the balance after the cash-out |
| `start`   | `{}`                             | dealer-only; starts the hand now |
| `action`  | `{ type, to? }`                  | `type`: fold/check/call/raise/allin; `to`: raise target (total wager) |
| `show`    | `{}`                             | the uncontested win's reveal: the winner puts their hand up for the table, once; the winner of an uncontested hand only |
| `away`    | `{ away }`                       | the sit-out toggle: `true` sits out, `false` rejoins — the seat, the chips, and the session all stay; mid-hand the toggle out folds the live hand at once, the next deal deals the returning seat in |
| `chat`    | `{ text }`                       | logged line, broadcast to the table — and noted to the chat file: a room born over the store wears the table's last words back after a restart |

### server → client

| message  | payload | notes |
|----------|---------|-------|
| `hello`  | `{ version, now }` | this boot's version (the package's plus the boot's stamp), pushed on every (re)connection; a client whose page first connected to a different version reloads itself, so a restarted server's CSS/JS changes reach open tabs. `now` is the server's clock: the snapshots' deadlines (`turnEndsAt`, `startsAt`, the escalation's `next.at`) ride as server epochs, and the client ticks them against its own clock through the offset this sets, so a skewed clock cannot misread them |
| `tables` | `[ { name, players, max, status, sb, bb, escalation, locked, home } ]` | the lobby registry: every table on offer (`max` is the seat cap, 9; `escalation` the table's schedule view, or `null`; `locked` the join-password flag — the password itself never rides the row; `home` marks the permanent default table, on every row); broadcast on connect-time requests and whenever players join or leave tables — the admin's kick and end-session re-broadcast the registry too, the disconnect path's own rule |
| `players` | `[ { id, name, table, status } ]` | the lobby's connected players: every session holding a live socket, by the table it holds — `status` `seated`, `watching`, or `lobby`, decided by the seat the session holds, not its type: a player session left seatless (an ended seat whose socket lives) takes the spectator's snapshot and reads `watching`; a session in the reconnect grace waits off the list. The lobby browsers' presence rides beside the sessions — one `lobby` row (table `""`) per pair the sessions do not already carry, noted by a pair-bearing browse and forgotten on join or disconnect. Broadcast with every `tables` push |
| `state`  | `{ v, table, status, round, stage, sb, bb, escalation, button, dealer, spectator, board, pot, players[], turn, turnEndsAt, startsAt, log[], result, you }` | full sanitized snapshot after every transition; `players[].hand` is non-null for the viewer, at a contested showdown, and at an uncontested win once the winner shows, `players[].away` flagging a sitting-out seat (the gate counts the live ones); `you.legal` only for the actor, `you.showable` for an uncontested win's winner before they show; a spectator (`spectator: true`, `you: null`) gets no hole cards at all |
| `event`  | `{ at, text, kind }`             | log line: `join`, `leave`, `hand`, `street`, `action`, `result`, `chat` |
| `error`  | `{ code, message }`              | also pushed on async failures (out-of-turn emits, being replaced) |

The `escalation` view (on `tables` rows and `state` snapshots) is `null` for
a static table; otherwise it carries `{ unit, every, levels, level, next }`:
the schedule's pairs, the level in force, and `next` — `{ sb, bb, at, hand }`
for the level ahead, `at` the wall-clock minute it opens (minutes tables — a
server epoch, like `turnEndsAt` and `startsAt`) or `hand` the hand it opens
at (rounds tables), `next: null` once the schedule's last level holds.

### error codes (in acks)

| code | meaning |
|------|---------|
| `bad-payload` / `bad-action` | validation failures |
| `name-taken` | another account sits under that name at the table — the per-table guard: a second password under a seated name is another account, and this is where it is refused |
| `table-full` | `join`: the table holds nine players and the joiner takes a fresh seat |
| `not-seated` | the player has no table |
| `not-dealer` / `too-few` / `in-hand` | `start` refusals |
| `disconnected` | `start` refusal: a seat is held by the disconnect grace; the hand waits for the reconnect (the message names the seat) |
| `not-your-turn` / `no-hand` / `rejected` | `action` refusals (engine rejected the wager) |
| `replaced` | *(error event)* the same playerId connected from another socket; the stepped-aside window returns to the lobby |
| `table-gone` | *(error event)* the room the session was bound to went away (the admin's close or delete — a room outlives its players); the window steps back to the lobby and the socket leaves the dead table's room with its session |
| `kicked` | *(error event)* `adminKick` took the player off the table, or `adminEndSession` dropped a spectator's session: the seat stands (the kick's), the session ends, and the socket leaves the table's room; the window steps back to the lobby, and the rejoin stays open |
| `password-required` | `join` at a locked table: no password given |
| `bad-password` | wrong password — `join` at a locked table, or the admin protocol |
| `locked` / `not-admin` | admin protocol: a lockout after repeated wrong passwords, or a socket that never signed in |
| `not-found` | admin `setBalance`/`sitOut`/`endSession`/`kick`/`startTable`/`closeTable`/`deleteTable`/`history`/`historyHand`/`replayHand`: no such player, table, recorded hand — or, for `setBalance`, no bank entry under the id (no junk entry is minted for a typo) |
| `not-empty` | admin `closeTable`: the table still holds players |
| `home` | admin `closeTable`/`deleteTable`: the home table — permanent, it refuses both, seated or not (the refusal answers after `not-found`, and ahead of `closeTable`'s `not-empty` count: the most specific answer wins) |
| `default` | admin `closeTable`/`deleteTable`: a default table — seeded from `tables.json`, it refuses both (the file is the boot's seed, not the run's, and the table would return on the next boot). The home table, the most specific refusal, answers `home` first; only the create line's tables close or delete |
| `no-table` | `join`: the lobby holds no table to seat at — `tables.json` seeded none, and there is no home to fall back to |

### Admin back office

`/admin` is a standalone page beside the game. It speaks a small sibling
protocol over the same socket bus, gated by the admin password
(`ADMIN_PASSWORD` env, default `admin` — the server warns at boot when it is):

| message         | payload                | notes |
|-----------------|------------------------|-------|
| `adminLogin`    | `{ password }`         | marks the socket as admin; the ack carries the roster. Wrong passwords count per address: `maxFails` (default 5) lock the address out for `lockMs` (default 30s, doubling with every failed round); the `locked` ack spells out the seconds left |
| `adminLogout`   | `{}`                   | signs the socket out; the page returns to the gate |
| `adminRoster`   | `{}`                   | `{ ok, players }` — every seated player across the tables; a busted player keeps the seat, flagged `away`: `{ id, name, table, status, chips, wager, total, away, connected }`. The lobby browsers ride beside the seats — one row per pair the seats do not already carry: `table` and `status` `lobby`, `chips` the bank's balance, `wager`/`total`/`away` null, `connected` true, sorted by name and appended after the seats |
| `adminSetBalance` | `{ playerId, balance }` | the admin's one chip edit: sets the account's off-table bank balance outright (whole chips ≥ 0; `not-found` when the bank holds no entry under the id). The bank is the seat's funding source, not the seat's stack — the stacks on the felt ride untouched, and the new figure reaches the table at the next buy-in. A real movement rides the file's ledger (below), tabled `bank` |
| `adminSitOut`   | `{ playerId }`         | sits a seated player out on the admin's word — the seat, the chips, and the session stay, and the rounds skip them; mid-hand the sit-out folds the live hand at once, the toggle's own path. A seatless session is not found: the button rides a seated row alone |
| `adminEndSession`| `{ playerId }`        | ends a session's grace now: a seated player stands up (mid-hand wagers become dead money; a disconnected seat's grace lapses at once), a seatless session (a spectator) drops — a connected spectator's socket goes with it (out of the table's room, the `kicked` push stepping the window back to the lobby), a lapsed session simply loses its session; a connected seated player's end keeps the session with its socket — the window takes the spectator's view, the lobby's column reading the seatless session as `watching` |
| `adminKick` | `{ playerId }`        | kicks a player off the table now, seated or watching: the seat stands (mid-hand wagers become dead money), the session ends with its grace, and the socket leaves the table's room and is pushed `kicked` — the window steps back to the lobby. The rejoin stays open; the buttons ride a roster row's Kick and a live session's row's Kick alike |
| `adminTables`   | `{}`                   | `{ ok, tables }` — the registry: `{ name, players, max, status, sb, bb, escalation, locked, home, default, seed }`. `default` marks every `tables.json`-seeded row (the home included) — the delete's refusal set, so the page's buttons stop where the server's gate stops. The admin's view carries each room's birth `seed`; the public `tables` wire never does (a public seed would leak future deals) |
| `adminCreateTable`| `{ name, smallBlind?, bigBlind?, levels?, escalation?, password?, seed? }` | opens a named table (up to 32 characters) with its own config: bare blinds, a `levels` schedule (`"10/25, 15/30"` or `[[sb, bb], …]`), an `escalation` trigger (`{ unit: "rounds"|"minutes", every }` — the schedule is required with it, whole rounds only, minutes may be fractional), a `password` (1–64 characters, trimmed) that locks the table — fresh joins, seated or watching, must give it — and a birth `seed` (a whole uint32, 0–4294967295; absent, a random one) fixing the room's shuffle sequence. A refused payload leaves no table behind; a taken name answers `exists` |
| `adminStartTable`| `{ name }`            | starts a hand without the dealer gate; the room's own checks (waiting, two players, short stacks) still apply |
| `adminCloseTable`| `{ name }`            | removes an empty table — its timers die with it, and the sessions bound to it are dropped; a table holding players refuses `not-empty`. The file's tables refuse alike — the home table `home`, the other defaults `default`, seated or not; only the create line's tables close |
| `adminDeleteTable`| `{ name }`           | removes the table seated or not: the sweep drops the sessions and steps every bound window back to the lobby (`table-gone`). The file's tables refuse — the home table `home`, the other defaults `default`; only the create line's tables delete |
| `adminBroadcast`| `{ text }`             | announces a line into every table's log ("The admin announces: …"), to seated and spectating sockets alike |
| `adminSessions` | `{}`                   | `{ ok, sessions }` — the session registry: `{ id, name, type, table, connected, graceLeftMs }`, the held column counting a disconnected seat's grace down |
| `adminBank`   | `{}`                   | `{ ok, bank }` — every account's off-table balance from the bank file: `{ id, name, balance }`, one row per entry sorted by name (`name` null for an entry that never carried one). The page renders it as its own section, polled like the sessions |
| `adminLedger`  | `{}`                   | `{ ok, ledger }` — the ledger file's history of admin chip changes, newest first: `{ at, playerId, table, name, from, to }`, `from` null when the change had no start worth carrying and `table` the table the player held their seat at. The page renders it as its own section |
| `adminHistory` | `{ table?, limit? }`   | `{ ok, hands }` — the settled hands, newest first (limit defaults to 50; `table` filters, an unknown one answers `not-found`), trimmed for the wire: `{ at, table, round, seed, players (names), board, winners, rank, pots (amounts) }`. The deck, the stream state, and the event stream are the replay's fuel and never ride it |
| `adminHistoryHand`| `{ table, round }`  | the history viewer's fuel: the recorded hand re-run on a fresh table into its steps, answering `{ ok, at, table, round, sb, bb, button, roster (ids and names, seat order), steps, result }` — the deal's step first (its `event` null), then one snapshot per event: `{ event, stage, over, byFold, board, pot (the pushed wagers), turn, players }`, each player carrying `{ id, name, chips, wager, total, folded, allIn, away, hand }`. `table` and `round` both required (`bad-payload`); a missing record answers `not-found`. The page steps through these street by street — no live table rides the viewer |
| `adminReplayHand`| `{ table, round }`   | the verify-replay: the recorded hand re-run on a fresh table off its record's fuel, answering `{ ok, match, board, winners, pots }` — `match` whether board, hands, winners, and pots reproduce the way the record settled. `table` and `round` both required (`bad-payload`); a missing table or a hand that never settled answers `not-found` |
| `adminResetAll`| `{}`                   | `{ ok, chips, players, bank }` — returns every player's wealth to the default buy-in: each seated stack to 1000, logged and synced, the walk riding the ledger one entry per reset stack, and the bank normalizing beside them — a seated player's entry zeroes (the stack rides back beside it), an unseated one returns to the grant — `bank` the number of entries moved. The tables, the sessions, and any hand in flight live on |

The override is the new settled truth: it rides the ledger (the time, the
chips before and after, the name the entry carries, the table the seat was
held at), logs to the table ("The
admin sets X to N chips"), and syncs every snapshot, so the felt shows it
immediately. The stacks themselves live in the run; the players' off-table
money lives in the bank — a seat's buy-in debits the balance, a cash-out
credits it back, and the balance follows the player across tables, sessions,
and restarts. The ledger file is a
`{ ledger: […] }` JSON document: every admin chip change, newest kept to the
500; the older shapes (the `{ stacks, ledger }` documents, the flat
`{ id: chips }` v1 maps) still read, carrying no ledger until the next note
rewrites them. The settled hands ride a second file of the same shape:
`history.json`, a `{ history: […] }` document, one entry per settled hand,
newest kept to the 500, the file landing whole by rename as each hand
settles: the room's seed, the mulberry32 stream state and the deck at the
hand's start, the roster, the engine-affecting event stream, and the settled
result — the fuel `adminReplayHand` re-runs a hand from, and
`adminHistoryHand` steps through. The players' balances ride a
third file: `bank.json`, a `{ bank: {…} }` document, one entry per player —
`{ at, name, balance }`, keyed by the account's id (the pair's sha256, the
rename-proof key), the name
kept current on every movement. Uncapped, no journal — the file carries
balances, not history — and landing whole by rename like its siblings. The
tables' talk rides a fourth: `chat.json`, a `{ chat: {…} }` document, one
entry per table — `{ at, name, text }` per message, oldest first, newest kept
to the 100 per table — the room's log being the room's short memory and the
file what outlives the restart: a room born over the store wears its table's
last words into the log's head. A short stack
sits out at the next hand start, as always — the seat stays, flagged `away`,
until the stack covers the big blind again and the player toggles back in. The
server pushes the roster, the table registry, and the ledger
to admin sockets after mutations and whenever the registry changes; the page
also polls every view every two seconds. Spectators hold no chips and stay off the roster,
but they do hold sessions — the sessions view lists them with their grace
countdowns, its Kick (shown on a live session's row, the roster's own kick)
steps one out now, and closing their table drops them.

`adminResetAll` is the wholesale counterpart: every player's wealth returns to
the default buy-in — each seated stack to the default (the engine's
`DEFAULT_CHIPS`, the newcomers' number), the walk riding the ledger as one
entry per reset stack, and the bank normalizing beside them (a seated
player's entry zeroes, an unseated one returns to the grant, so the system's
whole money is players × the default again) — while the tables,
the sessions, and any hand in flight carry on.

## Room options

`server/lobby.js` `DEFAULTS` (overridable per server via `start({ options })`): `turnMs` 30000, `startMs` 5000, `resultMs` 8000,
`graceMs` 120000, `logKeep` 100, `snapshotLog` 30, `smallBlind` 10,
`bigBlind` 25. Blinds can also be set per table:
`lobby.getOrCreate(name, { smallBlind, bigBlind })` — and so can a schedule
and its trigger: `lobby.getOrCreate(name, { levels, escalation })`, or
`lobby.createTable(name, { smallBlind, bigBlind, levels, escalation, password, seed })`,
the admin's validated path (the page's create line speaks `adminCreateTable`
in the same terms); a `password` locks the table's join gate. Every room is
born seeded — the create line's `seed` (a whole uint32) when one arrives,
else a random one: the seed rides the admin's table view alone (the public
`tables` wire never carries it), and the hand records key off it, the
mulberry32 state at each hand's start replaying the deal exactly.
`adminDeleteTable`/`lobby.deleteTable(name)` removes a
table seated or not — the create line's tables alone: the file's tables
refuse (the home, the `tables.json` entry flagged `home` and `lobby.homeName`,
answers `home`; the other defaults `default`). `closeTable` refuses the
file's tables alike.

The default tables are config, not code: `tables.json` at the repo's root
(committed; `start({ tablesPath })` names the file) carries a
`{ tables: [ … ] }` document, each entry a name plus the create line's own
config — `smallBlind`/`bigBlind`, `levels`, `escalation`, `password`,
`seed` — and an optional `home` flag. The lobby seeds itself from the file
at boot: the flagged entry (with none flagged, the first entry) is the home
table — the join's fallback and the registry's `home` row. Junk entries,
duplicates, and an unreadable file are the log's word — the lobby seeds with
what reads, and a file that seeds nothing leaves the lobby empty (a join
then answers `no-table`). The seed ships three tables: the static "House
Table" home, and the "5-Minute Blind Rise" and "10-Round Blind Rise" risers,
both the eight-pair schedule 10/25, 15/30, 20/40, 30/60, 40/80, 50/100,
75/150, 100/200 — one on a minutes trigger every 5, one on a rounds trigger
every 10. The file is the boot's seed, not a journal: admin-created and
admin-deleted tables live within the run, and the file's tables return on
the next boot — which is why the close and the delete refuse them (the home
with `home`, the rest with `default`); only the create line's tables are
ever taken down.