# Plan — name pins: the gate's second credential

The backlog's PIN item (AGENTS.md), shipped: no duplicate names, and a
4-digit PIN asked at the gate on new-name creation. A name is an account —
claimed once with a PIN, usable only with it. Settled with the user:

- **The pin file is the guard.** A name is claim-once; only the pin-holder
  can use it. The owner appearing twice (two browsers, same name+pin) is
  the same account, not a duplicate — no one-live-session-per-name rule.
- **One-screen gate.** Name + PIN together, one prompt, no probe message:
  `join` just gains a `pin` field. The server creates or checks; a wrong
  or missing pin raises the gate again.
- **No lost-pin recovery for now** — a lost pin means a new name. The gap
  (an admin pin-reset) stays a backlog note.
- **Existing names**: `pins.json` starts empty, so the first joiner under
  an old name claims it (the gate asks; there is nothing to seed from).
- **Pin format**: exactly four digits (`/^\d{4}$/` after a String coerce),
  stored as a sha256 hex — plaintext digits never reach the file.
- **Check order**: the pin check rides `join` right after the table
  resolves — identity first, ahead of the locked table's password, the
  cap, and `name-taken`. Spectators are gated alike: the name is the
  account, seated or watching. `name-taken` stays as the per-table guard
  (the owner's second browser at the *same* table still trips it).

Read AGENTS.md first — conventions, gotchas, the three-body rule. Close
green: `npm test` + `npm run lint`, both clean.

## Steps

1. `server/pins.js` — PinStore, the ledger's pattern beat for beat:
   - file `{ pins: { [name]: { at, pin } } }`, pin the sha256 hex; no cap
     (a name is claimed once and stays claimed — the registry, not an
     archive); atomic rename; missing/corrupt starts empty; junk entries
     filter out on load (name a non-empty string, pin 64 hex, at finite).
   - `has(name)`, `check(name, pin)` (samePassword against the hash),
     `claim(name, pin)` (false when taken), `save()` (dirty-guarded).

2. `server/server.js` + `.gitignore` — `pinsPath` start() param defaulting
   to `path.join(ROOT, "pins.json")` (the historyPath pattern); PinStore
   built, wired into `lobby.deps.pins`, returned from start(). `.gitignore`
   gains `pins.json` under Runtime data, the ledger's comment voice.

3. `server/handlers.js` — the join handler grows the pin:
   - `pin` coerced with String, must match `/^\d{4}$/` or `bad-payload`;
   - held name: no pin → `pin-required` ("that name is claimed — enter its
     PIN"), wrong → `bad-pin`;
   - new name: no pin → `pin-required` ("a new name chooses a PIN"), else
     `claim` + `save`;
   - the store is optional as the ledger's and history's (`lobby.deps.pins`
     guard — a lobby without one records no pins and gates none);
   - the check rides after the table resolves, before the password gate.

4. Client — the gate's second field:
   - `html/index.html`: `#gateRow` gains a PIN label + `#pinInput`
     (maxlength 4, inputmode numeric, autocomplete off) and a `#gateErr`
     error line under the row;
   - `client/state.js`: `playerPin` and `gateError` (the message the gate
     shows, "" when none);
   - `client/main.js`: `playerPin` read from localStorage ("playerPin");
   - `client/render.js`: the gate's prompt becomes name + PIN — trimmed
     name, four-digit pin (empty name focuses the name, bad pin focuses
     the pin), both stored, `gateError` cleared; renderGate stands when
     the browser holds no name *or* a gateError — a known name pre-fills
     the name field and the focus rides the pin;
   - `client/actions.js`: join's payload carries `pin` when the page holds
     one; a `pin-required`/`bad-pin` ack forgets the stored pin, sets
     gateError, and raises the gate (the resume and the lobby's pick
     both ride join(), so the refusal lands in one place);
   - `css/client.css`: the pin field's width and the error line, the
     phone query's gate column and the thumb rule unharmed.

5. Tests (pin everything new; house harnesses):
   - `test/pins.test.js` (new, the ledger unit's shape): load edges
     (missing, corrupt, junk filtered), claim/check/has, flush-and-readback
     (the hash on disk, never the digits).
   - `test/protocol.test.js`: the harness's joins carry a constant pin
     (the sweep — every direct emit and the join helper); new pins: a new
     name without a pin answers `pin-required` and claims nothing; with
     one, the join lands and the file carries the hash; a held name
     refuses pinless and wrong-pin joiners (`pin-required`/`bad-pin`) and
     admits the right pin; a spectator is gated alike; a malformed pin is
     `bad-payload`; `name-taken` still fires for the owner's second
     browser at the same table (matching pin).
   - `test/persistence.test.js`: the join helper carries the pin; a settled
     name's claim survives a restart — a wrong pin answers `bad-pin` after
     the restart, the right one through.
   - `test/client.test.js`: the gate's stand-up test grows the pin field
     (maxlength, the two-field prompt, the storage of both, the empty-name
     and bad-pin focuses, the gateError line); the resume test pins that a
     stored name+pin opens straight through and the join payload carries
     the pin; a bad-pin resume raises the gate with the name pre-filled.

6. Probe-first (house style — the gate's shape changed): a headless
   Chromium probe against the live server (`/tmp/opencode/pppins/`), at
   1280×900, 390×844, 360×640, and 320×568: both fields inside the
   viewport, overflowX at the rounding floor, the Play button unshrunken
   (the phone's 2.75rem thumb rule), the gateError line visible and the
   name pre-filled on a wrong-pin raise. Confirm it *fails* against the
   unfixed gate, confirm it passes after, record the figures in the commit.

7. Docs, same commit as the code:
   - README: the title-page paragraph (name + PIN, claim-once — the
     "future's door" line goes), the identity paragraph (the pin rides
     localStorage), the `join` row's `pin` field, the error table's
     `pin-required`/`bad-pin` rows, and the pins file's shape beside the
     ledger's and history's.
   - AGENTS.md: the Map gains server/pins.js and test/pins.test.js; the
     design rules' "two gitignored files" becomes three; a gotcha for the
     pin gate (claim-once, identity-first order, the per-table name-taken
     beneath it); the backlog's PIN entry shrinks to what remains — the
     lost-pin recovery (an admin pin-reset) and the bank/ban list keying
     off the now-authenticated identity.

## Commits

1. `docs: …` — this plan file alone (the phone-plan's precedent).
2. `server, client, css, test, docs: …` — everything else, one detailed
   paragraph in the log's voice, the plan file's deletion in it; working
   tree clean; never push.

## Gotchas the executor must not un-learn

- The pin check precedes the password gate, the cap, and `name-taken` —
  identity first; `name-taken` stays alive as the same-table guard
  (matching-pin second browser).
- `pins.check` hashes before comparing (samePassword against the hex, not
  the digits); the file never carries plaintext.
- The pin is optional on the wire (`pin` absent → `pin-required`, never a
  crash); String-coerce before the regex so a numeric payload either fits
  or is refused — never truncated.
- Protocol change = three bodies: handlers.js + the README tables + suite
  pins.
- A misbehaving `node --test` child can orphan itself — check
  `pgrep -f "node --test"`, prefer `--test-isolation=none` (gotcha 16).
- Lint style: tabs, CommonJS server-side, ES modules client-side,
  why-comments matching the neighbours.