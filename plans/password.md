# Plan — the password: the pin gate out, the pair as the id

The backlog's PIN item, settled with the user: the credential becomes a
password, and the password stops being a checked secret — it becomes a plain
part of the login identity. Nothing is stored: the combination of name and
password *is* the id. The pin system (pins.json, the sha256 registry,
claim-once, the identity-first check) goes with it, and the bank — already
keyed by an opaque player id — keeps working untouched on the new one.

## Decided

- **The pair is the login identity**: name + password, stored in localStorage
  as the pin is stored today (`playerName`, `playerPassword`). The gate asks
  both; the password is masked (`type="password"`), trimmed, non-empty, and
  capped at 64 — the table password's cap. The name's cap stays 24.
- **The pair is the id**: the account's id is the sha256 hex of
  `name + "\u0000" + password`, derived server-side on every join and every
  browse, and stored nowhere. The NUL keeps the pair unambiguous; a name or
  password carrying one is the accepted edge. The session, the seat, and the
  bank all key on it. No registry, no hash file, no claim — `pins.js`,
  `pins.json`, the pin check, and the claim ride the join's success go.
- **A wrong password isn't wrong — it's another account**: with nothing
  stored there is nothing to check against, so `pin-required` and `bad-pin`
  go and the gate rises only while the pair is incomplete. The same pair on
  any browser is the same account (the same id, the same bank); a different
  password under the same name is a different account — and the per-table
  name-taken guard still refuses the second one wherever the name sits.
- **The id rides the acks**: the join's and the listTables'/joinLobby's acks
  carry the derived `id` (null when the payload carried no pair — the
  anonymous browse's null). The client remembers it in `playerId` storage,
  as today's self-lookup key.
- **The legacy shape migrates through the gate**: the stored random
  `playerId` and the stored PIN are legacy — the gate rises once (the
  password missing), the pair mints the id, and the first ack overwrites the
  stored playerId. The old bank entry, keyed by the random id, is orphaned:
  dev data, the commit says so. The boot no longer mints a random id —
  `newId()` goes; the id is born from the pair, on the server.
- **The sign-out clears the id**: the id is the login's now, not the
  browser's — `clearIdentity` takes it with the pair. Today's "the playerId
  stays the browser's: it is the session key, not the account's" was true
  while the id was browser-born; the account and the browser's key are one
  now.
- **The gate's answer re-browses**: a first visit's connect-browse is
  anonymous (no pair yet), so the gate's answer stores the pair and re-asks
  listTables — the lobby's bank line (the grant under the new id) and the id
  land before the first table pick, and the first join's snapshot finds its
  own id in hand with no transient.

## The wire (a protocol change — three bodies)

- `join` payload: `{ name, accountPassword, tableName?, spectator?, password? }`
  — the `playerId` and `pin` fields go; the locked table's `password` stays
  (the account's rides `accountPassword`, the name free of collision). The
  payload's password is String-coerced as the pin's was — a numeric one
  rides, never truncated. bad-payload: "name and password are required".
- `listTables`/`joinLobby` payload: `{ name?, accountPassword? }` — the pair
  when the page holds it; the ack's `bank` and `id` derive from it, null
  when absent (the unnamed browse answers null, as today). The bank read on
  the browse keeps the entry's name current, as the join's and leave's do.
- The acks: `join` → `{ ok, id, bank }`; `listTables`/`joinLobby` →
  `{ ok, tables, players, bank, id }`.
- The error table: `pin-required` and `bad-pin` out; `name-taken`'s row
  loses "beneath the pin check". The check order's identity-first shape
  (gotcha 18) dissolves — the pair's presence is the payload's validity,
  tested first, and there is no check to order.

## The shape

- **server**: `handlers.js` grows the `accountId` helper (the sha256 of the
  pair) and the pair reads on the join and the browse; the pin block and the
  claim go. `server.js` loses the pins wiring (the `pinsPath` param, the
  store, `deps.pins`, the returned handle). `lobby.js`'s deps comments lose
  `pins?`. `.gitignore` loses `pins.json`. `server/pins.js` and
  `test/pins.test.js` are deleted.
- **client**: `state.js` — `playerPin` becomes `playerPassword`, and
  `gateError` goes (the pin refusals were its only source; the gate now
  stands on the pair alone). `main.js` reads the stored id without minting.
  `actions.js` — the pair rides the join and the browse, `keepId` remembers
  the ack's id, the gate's pin branch goes, and the browse grows its own
  `browse()` helper the connect handler and the gate's answer both call.
  `render.js` — the gate's password field, the pair rule (`up` while the
  pair is incomplete), and the re-browse on the answer. `html/index.html` —
  the gate's password input and the tagline's pair. `css/client.css` — the
  field's width (the pin's 5rem was four digits; the password owes more) and
  `#gateErr` out.

## The tests

- the protocol pins: the id over the wire (the ack's id equals the sha256 of
  the pair, the same pair re-joining answers the same id, two pairs under one
  name answer different ids), the name-taken at a table across pairs, the
  browse's id and figure, the anonymous browse's nulls, and the bad-payload's
  shape. The harness's joins carry a constant password; "the player's id" in
  the suite becomes the ack's.
- the persistence pins: the pair re-derives the same id across a restart and
  the bank re-seats from it (the bank's pins already key on the opaque id);
  the pins.json corruption pin goes.
- the client's: the gate's password field (masked, capped, any string), the
  pair's storing, the gate's pair rule, the answer's re-browse (the
  listTables on the wire, the bank line, the id remembered), and the
  sign-out's clearing of the id with the pair.
- the lobby, bank, and engine units are untouched — the id is opaque to all
  of them, which is the point.

## The probe

The gate's shape changes, so probe-first per the house style: a headless
Chromium probe against the live server (`/tmp/opencode/pppw`), the before-run
against the unfixed code failing as predicted (the password field missing at
every viewport, the pin field in its place), and the after-run passing at
1280×900, 390×844, 360×640, and 320×568 — the field masked and capped, the
login whole (the grant's figure under the gate's answer, the id's stability
across a reload), the row inside the viewport with overflowX at the rounding
floor. The figures ride the closing commit.

## The docs

- **README**: the title page's and the gate's paragraphs (the name-and-PIN
  prompt becomes the name-and-password pair), the identity paragraph (the
  pair stored, the id derived and remembered), the protocol rows (the join's
  payload and ack, the listTables' payload and ack), the error table's rows,
  the persisted files three (the pins' paragraph out), and the map (pins.js
  and pins.test.js out).
- **AGENTS.md**: the map, the persisted files four → three, the identity's
  sentence, gotcha 18 rewritten for the pair-as-id (the wrong password is a
  different account, not a refused one), and the backlog's PIN entry shrunk
  to what remains — the lost-password remedy and the ban list keying.

## The close

Green: `npm test` and `npm run lint`, both clean. Commits: this plan alone in
a `docs:` commit per the precedent; the code in one closing commit
(`server, client, html, css, test, docs: …`) with pins.js and its unit's
deletion riding it. No push.