# Plan — replays / hand history: seeds, recording, verify-replay

Backlog item: "Replays / hand history" (AGENTS.md). Scope settled with the
user: per-room seeds + hand-history recording (persisted, ledger-style) + an
engine-level verify-replay harness. The admin page's history section and a
step-through viewer are deferred (no client work this session, so no probe).

Read AGENTS.md first — conventions, gotchas, and the three-body rule for
protocol changes. Close green: `npm test` + `npm run lint`, both clean.

## Decisions (settled — do not relitigate)

- Every room is born seeded: a random uint32 (`crypto.randomInt(0, 2 ** 32)`)
  unless an explicit seed arrives via table options. `adminCreateTable` gains
  an optional `seed`. The seed rides the admin's table view only — the public
  `tables` wire stays byte-identical (a public seed would leak future deals).
- Engine change is minimal: `createRng(seed, state)` accepts an initial
  mulberry32 state; the seeded source exposes `state()`; `cryptoRng.state()`
  returns null. The state is one uint32 — the record/replay hinge.
- Each hand record carries the deck at hand start plus the stream state at
  hand start. The deck injection sidesteps position bookkeeping; mid-hand
  eviction reshuffles then replay from the restored state, exactly as the
  original did (nothing draws between beginHand's top and blinds()).
- The event stream captures everything engine-affecting: actions (incl.
  timeouts), mid-hand sit-out folds, mid-hand stands. Replay is a faithful
  re-run, not a re-deal.
- Persistence: `server/history.js`, a HistoryStore mirroring `server/ledger.js`
  — `history.json` beside it, gitignored, capped newest-500, atomic rename.
- Record `round` is the DISPLAY hand number (t.round + 1, matching "Hand #"
  and result.round); replay sets `t.round = record.round - 1`.

## Steps

1. engine/rng.js — `createRng(seed, state?)`: a given finite state replaces
   the natural `seed >>> 0` start (`state >>> 0`); the seeded object gains
   `state()` (current uint32); cryptoRng gains `state () { return null; }`.
   Extend the file's comment voice.

2. poker.js — `Table` holds `this.seed`: null when unseeded, else
   `Number(options.seed) >>> 0` (matching createRng's coercion). Constructor
   already passes options.seed to createRng; nothing else changes.

3. server/history.js — new HistoryStore, the ledger's pattern beat for beat:
   - file `{ history: […] }`, oldest first, capped HISTORY_KEEP = 500;
   - `noteHand(record)` (push, cap, dirty), `historyList()` (newest first),
     `find(table, round)` (newest match, else null), `save()` (tmp + rename),
     `load()` (missing/corrupt starts empty; junk entries filter out —
     validate lightly: at, table, round, seed, state, deck array, roster
     array, result object).

4. server/lobby.js —
   - TableRoom birth: `seed = deps.options.seed ?? crypto.randomInt(0, 2 ** 32)`
     (the home table included), passed into `new poker.Table(...)`.
   - `handRecord` capture at the top of beginHand — after sitOutShortStacks
     and setLevel, before startHand: `{ seed, state: t.rng.state(),
     deck: t.deck.slice(), roster: players.map({ id, name, chips, away }) in
     seat order, button, round: t.round + 1, level, sb, bb }`; plus
     `this.handEvents = []` reset there.
   - Events appended: applyAction's accepted action → `{ type: "action", who,
     action, to?, timedOut? }` (`to` = the room's resolved target for
     raise/allin, null otherwise); setAway's mid-hand fold → via-turn
     `{ type: "action", who, action: "fold" }`, off-turn
     `{ type: "fold", who }`; standUp's mid-hand stand (status "inhand") →
     `{ type: "stand", who }`. setShow/chat ride nothing (cosmetic).
   - onHandOver: record = handRecord + `{ at, table, hands: t.players.map(
     { id, name, hand }) (raw — Fold sentinels and sitter-out empties and
     all, seat order), result: this.lastResult }`;
     `deps.history.noteHand(record)` + `save()` when a store is present
     (the ledger's guard shape).
   - createTable: optional `seed` — must be an integer 0..0xFFFFFFFF, else
     `bad-payload` ("the admin's word deserves the error", the levels' rule);
     a refused payload leaves no table behind.
   - `adminList()`: list() rows plus `seed` — used by wireAdmin's push and
     the adminTables handler only.

5. server/replay.js — `replayHand(record)`, pure (poker.js + rng.js only):
   - fresh `Table(record.table, { seed: record.seed, smallBlind: record.sb,
     bigBlind: record.bb })`; `t.rng = rng.createRng(record.seed, record.state)`;
     `t.deck = record.deck.slice()`; seat the roster directly
     (`new poker.Player` + chips/away overrides — not join(), whose name
     check is noise); `t.button`, `t.round = record.round - 1`, `t.level`.
   - `startHand()`, then mirror events in order: action → `t.act(who, action,
     to ?? undefined)`; fold → `seat.fold()` + `t.evaluateStreet()` (the
     off-turn branch's own path — via-turn folds arrive as action events, so
     betting bookkeeping stays right); stand → `t.stand(who)` and, while
     `!t.handOver`, `t.evaluateStreet()` (gotcha 1: stand does not evaluate).
     Break when `t.handOver`.
   - Returns `{ board, hands (post-replay t.players' raw hands, seat order),
     winners, pots }`. Throws on a structurally bad record.

6. server/server.js + .gitignore — `historyPath` start() param defaulting to
   `path.join(ROOT, "history.json")` (the ledgerPath pattern); HistoryStore
   built, wired into `lobby.deps.history`, returned from start(). `.gitignore`
   gains `history.json` under Runtime data, the ledger's own comment voice.

7. server/admin.js — two gated messages:
   - `adminHistory { table?, limit? }` → `{ ok, hands }`, newest first,
     default limit 50, trimmed projection for the wire: `{ at, table, round,
     seed, players (names), board, winners, rank, pots (amounts) }` — no
     deck/state/events. `table` filters; `not-found` when the table is unknown.
   - `adminReplayHand { table, round }` → `history.find(table, round)`;
     `not-found` when absent; replay, deep-compare board/hands/winners/pots
     against the record; `{ ok, match, board, winners, pots }`.

8. Tests (pin everything new; house harnesses):
   - rng.test.js: `createRng(seed, state)` equals the stream advanced to that
     state; `state()` round-trip; cryptoRng.state() null.
   - test/history.test.js (new, the ledger unit's shape): load edges, cap,
     noteHand, historyList order, find, flush-and-readback.
   - test/replay.test.js (new): play hands through a real TableRoom (lobby
     unit style, seeded), capture records, replay — board/hands/winners/pots
     reproduce; a mid-hand stand (dead money, gotcha 2) and a mid-hand sit-out
     fold both replay true; chip conservation holds on the replayed table
     (gotcha 6); different seeds diverge.
   - protocol.test.js: boot with a temp historyPath (the boot() helper's
     ledgerPath pattern); over real sockets play a hand; adminHistory returns
     it; adminReplayHand answers `match: true`; the file on disk carries the
     entry; `adminCreateTable` with a seed → two same-seed tables with the
     same roster deal identical first hands (force-start, compare boards);
     the seed rides adminTables rows and not the public `tables` push.
   - persistence.test.js: history survives a restart (the ledger's pin shape).

9. Docs, same commit as the code:
   - README: admin protocol rows (adminHistory, adminReplayHand), the
     adminCreateTable `seed` field, the history file's shape beside the
     ledger's, the seed rule in Room options.
   - AGENTS.md: Map gains server/history.js, server/replay.js, the test files;
     the backlog entry shrinks to what remains open (the admin page's history
     section / step-through viewer), noting the shipped foundation.
   - plans/replays-hand-history.md is deleted in the closing commit (a shipped
     plan goes; its story lives in the commit).

## Commits

1. `docs: …` — this plan file (carried by its own commit already).
2. `engine, server, test: …` — everything else, one detailed paragraph in
   the log's voice, the plan file's deletion in it; working tree clean;
   never push.

## Gotchas the executor must not un-learn

- stand() does not evaluate the street (gotcha 1); pots' dead-money
  adjustment is the stand path (gotcha 2); chip conservation is the tripwire
  (gotcha 6); pot.shares index-aligns with winners (gotcha 12).
- Protocol change = three bodies: admin.js + README tables + suite pins.
- A misbehaving `node --test` child can orphan itself — check
  `pgrep -f "node --test"`, prefer `--test-isolation=none` for targeted
  runs (gotcha 16).
- Lint style: tabs, CommonJS server-side, why-comments matching neighbours.