# Plan — the bank: chips as a per-player global balance

The backlog's bank item, settled with the user. Today every join, rejoin,
and move re-buys at the default 1000 and the stack dies with the room; the
bank holds one persisted balance per player, keyed by `playerId` (the
rename-proof key the ban list will want too), following the player across
tables, sessions, and restarts: a seat costs a buy-in from the bank, a
cash-out credits it back, and a bust carries the remainder over.

## Decided

- **The first-time grant**: a player with no bank entry is granted a fresh
  `DEFAULT_CHIPS` (1000) the first the bank is read for them — any join,
  seated or spectating. No seeded pool the admin tops up; the grant is the
  bank's first movement, and a player's balance therefore always starts at
  the buy-in. The lazy grant also makes the lobby's bank figure honest from
  a first visit, even one that never seats.
- **The seat is partial**: a buy-in seats `min(balance, DEFAULT_CHIPS)` and
  debits exactly that. A seat below the big blind sits out under the
  existing short-stack rule — no new refusals anywhere. A zero balance seats
  at 0 and sits out ("is out of chips") until an admin tops the stack up,
  exactly like a bust today; the admin's override is the recovery, and the
  overridden number lands in the bank at the next cash-out.
- **The ledger stays the admin's**: bank movements ride no ledger entry.
  `bank.json` carries each player's current balance and nothing else — no
  journal. The game's own chip movements already note nothing today; the
  bank keeps that rule.
- **resetAll restores every player's wealth to the buy-in**: seated stacks
  go back to `DEFAULT_CHIPS` (the walk riding the ledger as ever), and the
  bank normalizes beside them — a seated player's entry zeroes, an unseated
  one returns to `DEFAULT_CHIPS` — so the system's whole money is
  players × 1000 again, the clean slate's promise. (A literal "every entry
  to 1000" would double a seated player's wealth; the normalization is the
  honest reading.) Bank movements ride no ledger, the grant's own rule.
- **setChips is unchanged**: the override moves the seated stack only, the
  bank untouched — off-table money is the bank's alone. The overridden
  number reaches the bank when the player next cashes out.
- **The client shows the figure in the lobby**: a "Your bank" line above
  the lobby's columns. The balance rides the `join` ack, the `leave` ack,
  and the `listTables`/`joinLobby` acks (whose payload gains an optional
  `playerId` — the client's is born at boot and always in hand, so a
  lobby-only browser, bound to no session, can still ask). The figure
  refreshes on connect, browse, join, and leave; an admin reset mid-browse
  lands on the next refresh — the accepted staleness, the lobby's own
  pushes carry no per-player figures.

## Shape

`server/bank.js` — `BankStore`, the ledger's pattern beat for beat:
`bank.json` gitignored (a fourth runtime file beside the ledger, the
history, and the pins), a `{ bank: { … } }` document, one entry per player
(`{ at, name, balance }` — the name kept current on every movement for the
admin's future eyes), missing or corrupt starting empty with the log's
word, junk entries filtering on load, the flush landing whole by rename,
and the dirty flag gating the write. Uncapped: an entry is one player, and
the registry of players is the registry. `start()` grows the `bankPath`
param (the pinsPath pattern) and wires the store into `lobby.deps.bank`;
the store is optional as the ledger's and history's — a lobby without one
behaves exactly as today (full buy-in, no credit, no reset).

The engine's one change: `poker.Player`'s constructor takes an optional
chips argument, defaulting to `DEFAULT_CHIPS` as ever. The room's buy-in
hands it the seat's amount.

## Movements

- **Buy-in** — `TableRoom.joinPlayer`, the seat's only birth: a fresh seat
  debits `min(balance, DEFAULT_CHIPS)` and news the Player with it. A
  resumed seat (same run) moves nothing — the grace and the reconnect ride
  the seat, not the bank; a rejoin after a restart is a fresh seat and
  buys in from the balance as any join does.
- **Cash-out** — `TableRoom.standUp` captures the leaver's chips *before*
  `table.stand()` splices them (the same number the replay records carry
  for the mid-hand stands' dead money) and credits the bank. Every path
  that removes a seat funnels through standUp — leave, kick, end-session,
  the grace's lapse, a table move's freeing — so the credit rides each
  without new plumbing. `Lobby.remove` walks its room's seated players and
  credits them too before the sweep: the delete's whole point is a room
  going away *with players*, and their stacks would otherwise vanish
  uncredited (closeTable only ever deletes the empty, so the walk is a
  no-op there; the home guard never reaches a deletion).
- **Grant / credit / reset** — as decided above.

Money in the system is then conserved: grants in = Σ bank balances + Σ
seated stacks + dead money in flight. At rest, grants = bank + stacks.

## The three bodies

- **server**: `bank.js` (new), `server.js` (the wiring), `lobby.js`
  (joinPlayer's buy-in, standUp's credit, remove's walk, resetAll's
  normalization), `handlers.js` (the join/leave acks' bank, the
  listTables payload's playerId), `poker.js` (the Player's chips arg).
- **client**: `state.js` (`STATE.bank`, set from the acks), `actions.js`
  (the join/leave/listTables acks feeding it, the payload's playerId),
  `render.js` + `html/index.html` + `css/client.css` (the lobby's bank
  line).
- **test**: `bank.test.js` (new unit — the load edges, the lazy grant, the
  partial and full buy-ins, the credit, the credit-creates-an-entry
  forgiveness, the reset's two halves, the flush-and-readback, the dirty
  flag's no-write); the lobby unit (the buy-in's grant-then-debit, the
  partial seat, the resume's stillness, the standUp's credit, the delete's
  cash-out, the resetAll's bank half, and the bankless lobby's unchanged
  behaviour); the protocol pins (the join ack's bank and a partial seat
  over the wire, the leave's credit, a table move's credit-and-debit, the
  listTables' playerId-borne figure, the resetAll's two halves); the
  persistence pin (the balance surviving a restart and re-seating from it,
  the corrupt file starting empty); the conservation pin (grants = bank +
  stacks at rest across a scripted run); the client's (the lobby's bank
  line from the acks).

## The probe

The lobby's bank line is a new visual surface, so probe-first per the house
style: a headless Chromium probe against the live server (`/tmp/opencode/`),
the before-run failing against the unfixed code with the line missing, the
after-run passing at 1280×900, 390×844, 360×640, and 320×568 — the line
present and legible, the lobby's columns unshoved, overflowX at the
rounding floor. The figures ride the closing commit.

## Docs

- **README**: the design rule (the bank beside the run-only stacks), the
  fourth persisted file's shape, the protocol rows (`join`/`leave` acks'
  `bank`, `listTables`' payload and ack), the admin rows (setChips'
  untouched bank, resetAll's normalization), and the map.
- **AGENTS.md**: the map (bank.js, bank.json), the persisted files three
  to four, the design rule's stacks sentence amended, and the backlog's
  bank entry gone — shipped whole. The ban list keeps its note that
  playerId is its key too.

## Close

Green: `npm test` and `npm run lint`, both clean. Commits: this plan alone
in a `docs:` commit per the precedent, the code in one closing commit
(`server, client, html, css, test, docs: …`) with this file's deletion
riding it. No push.