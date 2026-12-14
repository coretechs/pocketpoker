# Audit findings — the December 2026 bug hunt

The audit of the recent run of commits (HEAD 55d77d5 back through the gate /
ledger / bank / password / tables.json work) for bugs and oversights. Read-only
at the time of writing — nothing here is fixed yet; this file is the worklist.
Baseline at the audit's close: 282 tests green, lint clean.

Order of attack: 1 and 2 first (money and wire consequences), then the three
lows, then the cosmetics as taste allows.

## 1. MEDIUM-HIGH — blinds() eviction bypasses the bank credit (chip leak)

beginHand (server/lobby.js:460-535) runs `sitOutShortStacks()` at line 465 with
the OLD level's bb, then `setLevel(idx)` at line 495 (the rise lands), then
`startHand()` → `blinds()` (poker.js:297) at the NEW bb. A player holding chips
in [old bb, new bb) passes the sit-out gate, then blinds() evicts them via the
engine's `leave(name)` (poker.js:330-341) — the one seat-removal path that
never goes through `standUp`, so no `bank.credit`. Their stack vanishes: the
design rule's conservation (grants in = Σ bank + Σ stacks at rest) breaks by
exactly that stack. Verified by probe (a two-seat rounds-rising table at the
25→30 rise, a 27-chip seat: gone from the table, bank balance 0).

- Reachability: any rising table at a level boundary — both tables.json risers,
  or an admin create with levels + escalation. Rare in practice, real.
- `Table.leave()` is called only from `blinds()` (poker.js:332, 338), so this
  is the sole bypass; every other removal funnels through `standUp`'s credit.
- Secondary, same path:
  - If the eviction drops live below 2, `startHand` deals anyway — a lone
    player's "hand" runs and resolves uncontested on the turn timer (no stall,
    but a bizarre hand; canStart's gate was passed at the old bb and never
    re-checked after the rise).
  - The evicted player's window gets no push — no kicked, no table-gone, and
    applyState doesn't reconcile a missing seat — so it silently becomes an
    unannounced spectator, while localStorage still names the table and a
    reload re-buys from the leaked bank.
  - `handRecord`'s roster is captured before startHand (lobby.js:506-516), so
    the record carries the evicted player; replay re-runs the eviction
    deterministically, but replay.js's stated invariant "Σ chips + Σ stood is
    the roster's sum" (replay.js:51) fails for such records.
- Engine quirk (pre-existing): `leave()` when the leaver is the button does
  reset() + round++ — the display hand number can jump a hand at a rise
  boundary.
- Fix shape: route the eviction's credit — either beginHand's post-startHand
  gone-player loop (lobby.js:522-527) credits each evicted stack through the
  bank, or blinds() reports the evicted and the room stands them through
  standUp (mid-hand repair not needed — the eviction is at the deal, before
  the street's first action).

## 2. MEDIUM-LOW — countdown clock-skew correction has the wrong sign

state.js:34-38's comment says serverOffset is "the server's clock minus this
page's" (S − C), but applyHello (state.js:151) computes `Date.now() - now`
= C − S — the opposite. clientTime (render.js:364-366) computes
`serverTs - offset`, which is correct only for S − C. Deadlines ride the wire
as server epochs (turnEndsAt, startsAt, the escalation's next.at), so with
skewed clocks every countdown reads `true remaining − 2×(C − S)`: a client
5s ahead reads a 30s turn timer as 20s and a 5s auto-start countdown as 0.
Clocks in sync (the common case): invisible.

- The test hides the bug: client.test.js:210-245 builds its deadline from the
  PAGE's clock (Date.now() + 4000) and mislabels it a server epoch, pinning
  the wrong end-to-end expectation.
- Fix shape: flip one sign — applyHello sets `now - Date.now()` (matching its
  own comment and clientTime's subtraction) — and reshape the test to build
  the deadline in server time (hello's now + 4s), asserting the rendered
  target lands 4s out on the page's clock.

## 3. LOW — endSession on a connected spectator leaves a zombie subscription

lobby.js:1264-1269: endSession's seatless branch deletes the session and
re-broadcasts, but never detaches the socket — no room leave, no error push,
compare kick's kickOut (lobby.js:1292-1298). The connected spectator's window
keeps collecting the room's pushes with no session behind them and no snapshots
to reconcile. Unreachable from the admin UI today (endNow hides when the
session is connected), so protocol-only.

## 4. LOW — Lobby.remove() credits the bank before the home guard

lobby.js:1031-1040: the credit walk runs first, then the home branch returns
with the players still seated. Currently unreachable (close and delete refuse
the home table), but if the belt ever engages, a second remove() on a populated
home would double-credit. Ordering hazard only — move the walk after the guard,
or gate it on the room actually going away.

## 5. LOW — enterTableFromLobby sets STATE.tableName before the join succeeds

render.js:340-351: a refused join (table-full, name-taken, bad-password) leaves
the in-memory tableName pointing at the failed table; applyError clears it only
on table-gone / kicked / replaced (state.js:105-134). The join handler's home
fallback covers unknown names only, not full ones (handlers.js:114, 136), so a
reconnect after a refused join auto-resumes onto that table (actions.js:118)
and is refused again. Storage keeps the old name; only the in-memory resume is
poisoned.

## 6. COSMETIC — misc

- clearSeat and clearTable (state.js:189-210) are byte-identical bodies.
- Admin sit-out logs twice: "The admin sits out X" (lobby.js:1230) plus the
  setAway's own "X sits out" (lobby.js:796).
- clearIdentity doesn't clear STATE.bank — the stale figure shows behind the
  gate until the re-browse ack lands.
- listTables reads bank.balanceOf twice (handlers.js:83, 85) — grant, save,
  read; harmless.
- Chat merge dedupes on (at, text): two genuine same-ms same-text chat lines
  collapse in the merged feed (applyState's acknowledged tradeoff,
  state.js:74-81).
- rankHand's Full house branch reads handType["Pair"][0], which for a 6–7 card
  set containing two pairs would be the LOWER pair (Pair is never updated when
  Two pair is set). Latent — every call site feeds rankHand ≤5 cards
  (poker.js:439 via getCombos; describeHand likewise) — but a future caller
  passing 6–7 cards straight would silently mis-rank.

## Progress log (the fixer's running record)

> The handoff file: every step lands here as it happens, so a fresh agent can
> pick the work up cold. Newest entries at the bottom. Baseline re-verified
> before the first fix: `npm test` green, `npm run lint` clean, tree clean at
> 0bcf9e0.

### Reading pass (done)

All six findings re-read against the code; the code matched the audit's line
references. Fix shapes settled, in attack order:

1. **blinds() eviction** — fix by *prevention*, not credit routing: beginHand
   re-runs `sitOutShortStacks()` right after `setLevel(idx)` (the new bb) and
   re-checks `canStart()` before dealing; the rise log moves after the re-check
   so a failed gate logs no premature "The blinds rise". The evicted player
   then sits out (seat, chips, and session stay — the same shape as every
   between-hands short stack), the gate holds when the rise drops live below
   two, the record's roster (captured after) carries the sitter as `away`, and
   blinds() structurally cannot evict at the deal anymore (every live seat is
   ≥ the new bb, and sb ≤ bb) — so the replay invariant holds too. The
   gone-player loop stays as a belt and gains the bank credit (chips captured
   in `before` before startHand), so an eviction that ever recurs credits
   instead of leaking. The engine's `leave()`-on-button round jump is now
   unreachable from a live room; left in the engine for standalone use.
2. **clock skew** — flip `applyHello` to `now - Date.now()` (S − C, matching
   its comment and clientTime's subtraction); reshape both client tests to
   build deadlines in server time (hello's now + X) and assert the rendered
   target in page time.
3. **endSession zombie** — the seatless branch detaches the socket the way
   kick's kickOut does: leave the table's room, push error (code "kicked" —
   the client's existing step-back trigger — message "the admin ended your
   session"). No wire change; the seated branch keeps its pinned stay-bound
   behaviour.
4. **remove() ordering** — move the bank credit walk below the home guard, so
   the walk runs only when the room actually goes away.
5. **enterTableFromLobby** — capture the previous tableName/spectator, restore
   both on a refused join's ack (the refusal rides the ack, and send()'s
   applyError carries no code, so the restore rides join()'s own ack in
   render.js).
6. **cosmetics** — clearSeat delegates to clearTable (one clearing, two
   callers' names); admin sit-out suppresses setAway's own line via an
   `attributed` flag (the admin's attributed line stands, the kick's shape);
   clearIdentity clears STATE.bank; listTables reads balanceOf once;
   rankHand's Full house branch takes the higher of the two pair candidates
   (`Math.max(Pair[0], Two pair ? Two pair[0] : 0)`), belt for a future
   6–7-card caller; the chat merge's same-ms collapse stays as recorded
   (acknowledged tradeoff).

### Step log

- **Finding 2 — done (code + tests), committing.** `client/state.js`
  applyHello: the offset flips to `now - Date.now()` — the server's clock
  minus the page's, matching the STATE comment and clientTime's subtraction
  (the old sign made every skewed countdown read true-minus-twice-the-skew).
  Both client pins reshaped to build deadlines in server time: the hello
  offset test asserts ≈ −2500 for a server 2.5s behind, and the countdown
  test builds `serverNow + 4000` / `+ 5000` and asserts the rendered targets
  land 4s/5s out on the page's clock (the skew cancels for durations; the
  offset keeps the absolute epochs honest). Differential: both pins fail
  against the unfixed sign (offset reads +2500), pass against the fix.
  Client suite 42/42.
- **Finding 1 — done (code + test + README), committed 4fecf11.** `server/lobby.js`
  beginHand: the second `sitOutShortStacks()` sits right after `setLevel(idx)`
  and the `canStart()` re-check follows it (sync + broadcastTables + false on
  the hold); the "The blinds rise" log moved after the re-check so a held
  gate logs no premature rise; the gone-player loop now captures
  `{id, name, chips}` before `startHand` and belts the bank credit
  (`bank.credit` + save per gone seat) beside its log line. New lobby unit:
  "the rise re-gates at the new blinds — the short stack sits out, the money
  holds" (bankedLobby; the 27-chip seat between 25 and 30 keeps seat, chips,
  and bank; the held gate logs no rise; the top-up + toggle deals at the
  risen blinds). README's rise paragraph gained the re-gate clause. Suites:
  lobby 44/44, protocol+replay+history+simulation 68/68 green.

Tests to grow: the lobby unit (the rise's re-gate, banked), the protocol pin
(endSession's detach push), the client suite (the reshaped countdown pair, the
refused join's restore, the sign-out's bank clearing), the evaluator unit
(two-pair full house), and a remove()-ordering pin. README/AGENTS.md touched
only where a documented rule changes (finding 1's sit-out-at-the-rise reads
like the between-hands rule; check the README's short-stack wording).

## Clean passes (no findings)

engine/evaluator.js (the powers-of-two pointMap makes 5-card sums unique per
set — straight detection is collision-free), server/bank.js, server/replay.js,
resetAll's and halt's bank halves, standUp's capture-before-splice credit,
html/admin.html, and the pair-id vs name-eviction interplay (joinPlayer's
rename refusal, lobby.js:269).