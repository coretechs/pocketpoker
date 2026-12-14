# Notes — pocketpoker

Progress snapshot and gotchas for the next session. (Last updated after the
ledger entries learned the table — 2026-12-14.)

## Where things stand

- **The ledger entries learn the table (2026-12-14)**: a ledger entry now
  carries the table the player held their seat at when the admin changed
  their chips. `noteChange` grows its fifth argument (`noteChange(id, from,
  to, name, table)`) and the entry's shape becomes `{ at, playerId, table,
  name, from, to }` — `table` reads under the name's own rule (a trimmed
  string, null when blank or missing), so the older shapes' entries and any
  nameless note still load, simply without one. The lobby's two note sites
  (the override's setChips, the reset-all's walk) hand their room's name;
  the reset's walk carries each stack's own table, one entry per room. The
  admin page's ledger grows a Table column between Player and Change
  (an entry without one reads "—"), and the wire carries the field through
  `adminLedger`'s pushes and polls. Tests: the ledger unit (the note's
  table, the blank-table rule, the flush-and-readback pin), the lobby unit
  (the override's and the reset's notes with their tables — the reset's
  spanning two rooms proves each entry carries its own), the protocol and
  persistence pins extended to the field over the wire and across a
  restart, and the admin page's render. README carries the entry shape on
  the protocol table and the ledger paragraph. Lint clean.

- **The hole cards stop moving on the phone (2026-12-14)**: the cards used
  to ride up and down as the action buttons came and go — the turn passing
  to you, the raise component arriving or dropping, the win's Show. Two
  centering effects, both off `#playerBox`'s `align-items: center` over
  flex lines whose heights change with the controls: on the phone, the
  empty box's 13.6225rem reserve stretched the lone line and dropped the
  cards ≈25px against their top-flush position; in the landscape query,
  the box centred the shrunken pair in the controls' taller line (a 67px
  drop at 844×390 between the full controls and the win's Show). The cards
  now pin to the top of their line in both queries — `align-self:
  flex-start` on `#playerCards` in the 600px query and the landscape one
  (the 600-wide overlap already wore the phone's pin) — so they ride the
  same top with the area empty or full, and the reserves stay as they
  were: their charge is the box's height (and the stack below it), not
  the cards'. Probe-first (kept at /tmp/opencode/ppyou/cardshift-probe.js,
  headless Chromium over the live server, the six phone widths plus the
  two landscape overlaps and the desktop): the probe failed the unfixed
  CSS with exactly the predicted jumps (25–33px at every phone width),
  and passes after — the cards' top holds to 0.3px across waiting, your
  turn with a raise range, the rival's turn (the empty area), the
  uncontested win's Show, and your turn short of a raise (the stack
  admin-stepped to the big blind); the box's height holds to 0.44px on
  the phone and the desktop is unchanged. One honest residual, out of
  this plan's scope: in landscape the box's own height still varies
  between states — the empty reserve (≈253px) against the full controls
  (≈243px), and the Show / lone-controls states collapsing it to ≈119px —
  which moves the quadrant below the box, never the cards. CSS only, no
  render or wire work (the sig guard had nothing to say). 233 tests,
  lint clean.

- **The stacks file becomes the ledger (2026-12-14)**: the store stops
  keeping stacks. `server/stacks.js` becomes `server/ledger.js` — a
  `LedgerStore` whose file is `{ ledger: […] }` and nothing else: one entry
  per admin chip change (the override, the reset-all's walk), each with its
  time, the chips before and after, and the name the change was made under.
  The stacks live in the run, not in a file: the join's buy-in write, the
  between-hand settle, the leaver's cash-out, and the delete's settle are
  gone from the persistence side, and a rejoin, a move, or a restart
  re-buys at the default. The admin's stacks browser goes with it —
  `adminStacks`, `adminSetStack`, `adminDeleteStack` leave the protocol,
  the page loses the stacks section, its rows, and its add line — and
  `adminLedger` is the file's whole view: the lobby's override and reset
  take the named notes themselves (`noteChange(id, from, to, name)`), and
  `resetAll` saves once, only when a walk actually moved. The older shapes
  still read: the `{ stacks, ledger }` documents carry their ledger over
  (the stacks section dropped), the flat v1 maps carry none, and the next
  note rewrites the file whole. The gitignored dev file is `ledger.json`
  now. Tests: the ledger unit (the load edge cases, the note's keeps, the
  cap, the rename flush), the lobby unit (the delete settles nothing, the
  busted rejoiner via the admin's zero, the rejoin rebuys, the override's
  and the reset's named notes), the protocol (the busted seat and the
  sit-out seeded through `adminSetChips`, the overrides → reset run's
  ledger, the ledger view over the wire, the game's own chip movements
  noting nothing), the admin page (the stacks browser's tests out, the
  refresh never asking for the file), and the persistence suite re-pinned
  to the ledger (the override across a restart, the settled hand writing
  nothing, the corrupt file, the rename flush). README carries the
  protocol table, the file's shape, and the tree. 233 tests, lint clean.

- **The stacks file gains names and a ledger (2026-12-14)**: the file stops
  being a flat `{ id: chips }` map and becomes `{ stacks: { id: { name,
  chips } }, ledger: […] }`. Every settled stack now carries its username —
  the lobby hands the name on every set (the join's buy-in, the between-hand
  settle, the leaver's cash-out, the override, the reset) — and the admin
  ledger records every chip change an admin makes: the override, a plant
  into the file, and one entry per stack for the reset-all's walk, each with
  its time, the chips before and after, and the name the entry carries (the
  `from` of a plant reads `null` — the id held no stack). The ledger outlives
  `del` and `clear` (it is the history of the file, not its contents), keeps
  the newest 500 entries, and rides `adminLedger` — pushed beside the stacks
  view, polled by the page, which renders it under the stacks browser with
  the walk coloured up or down. The browser's add line grows an optional
  Name field, and a ghost now reads with the username the file itself holds.
  The old flat shape still reads: its entries load nameless and the next
  save rewrites them. Tests: the stacks unit (the v1 migration, the name's
  keep-and-replace, the ledger's notes, flush, cap, and its surviving the
  wipe), the lobby unit (the override's and the reset's notes), the protocol
  (the ledger riding the file through an overrides → reset run and outliving
  the delete, the named ghost, the named plant), the admin page (the ledger
  render and the add line's name), and the persistence suite re-pinned to
  the new shape with the name's pin. README carries the file's shape, the
  ledger note, and the admin table's four missing rows
  (`adminStacks`, `adminSetStack`, `adminDeleteStack`, `adminLedger`).
  237 tests, lint clean.

- **The kick and end-session learn to re-broadcast (2026-12-14)**: the
  registry stops going stale after the admin's removals. `broadcastTables`
  was never reached from `kick` or `endSession` — the disconnect path had
  learned to re-broadcast ("a window's departure leaves the column at
  once"), but the kick path hadn't: the stand moved the table's count and
  the session's column entry moved with it (the kicked session leaves;
  the ended seat's kept session flips to the watch), and the lobby's
  players column and the tables' rows stayed stale until the next join lit
  a push. Both now re-broadcast on the way out, on every success branch —
  a kick that empties a non-home room has already pushed through the room's
  sweep, and the second identical push is the wire's own redundancy rule,
  as on the leave path. And the column's status stops lying about the
  seat: `connectedPlayers` read every non-spectator session with a live
  socket as `seated`, but end-session leaves seatless player sessions
  behind (a connected ender's seat stands, the session stays with its
  socket — the pinned two-stage end), and those take the spectator's
  snapshot. The status is now decided by the seat the session holds —
  `seated` only while the bound room seats them, `watching` otherwise —
  so the seatless ender reads as the watch. Tests: the lobby's
  connectedPlayers unit grows the end-session's seatless session (the seat
  stands, the session stays, the column reads watching), the protocol's
  kick test pins the registry's ride (the column loses the kicked window,
  the row counts the seats left, and the watcher's kick too), and the
  admin test the end's two pins (the seatless session reads as the watch,
  the dropped session leaves the column at once). README carries the
  players row's seat rule, the tables row's broadcast note, and the
  adminEndSession row's connected-end clause. 232 tests, lint clean.

- **Every user gets a colour of their own in the chat (2026-12-13)**: the
  chat pane's per-user colours stop hashing. `chatColor` hashed the name
  mod 360, and two names could land on the same hue — the feed's promise
  that every user wears a distinct colour held only by luck. Now a name is
  handed its hue the first time its speaker speaks: a module map steps
  names off the golden angle (137.5° a turn), so successive speakers land
  as far from the last on the wheel as the ring allows and no two users
  collide within a session — the same user keeps one colour across the
  whole feed, tables included. Brightness and saturation stay the
  `hsl(h, 65%, 72%)` that reads well on `#333`; the speakerless line keeps
  the plain chat green. The chat test grows a third speaker and pins the
  guarantee: three speakers, three distinct colours, one per user. 232
  tests, lint clean.

- **The admin gains the kick (2026-12-13)**: the back office can take a
  player off the table and the registry right now — `adminKick`. A seated
  player stands on the leave path's own mechanics (the stack cashes out,
  mid-hand wagers become dead money, the street repairs around the gone
  seat — a mid-hand kick of one of two seats resolves the hand at once,
  the dead money the lone seat's uncontested win), the session ends with
  its grace, and the socket is detached with both: out of the table's
  room and pushed a new `kicked` error, which steps the window back to
  the lobby the way `table-gone` does — the name stays, the rejoin stays
  open (the ban-list candidate below remains the standing refusal). The
  session is deleted before the stand, so the last kick's room sweep never
  doubles the push with a `table-gone`; a seatless session (a watcher) is
  simply detached. The page grows the button wherever a player can be
  reached: a Kick on every roster row beside Sit out (a sitting-out seat
  rides it too), and a Kick on a live session's row — the held rows keep
  End now. Tests: the protocol's kick test (the mid-hand kick's cash-out
  and repair, the window's push and step-back, the room surviving the
  last kick, the watcher's kick, the refusals), the admin page's button
  pins, and the client's kicked step-back pin. README carries the
  protocol row and the error code. 232 tests, lint clean.

- **The stood bench dies — a busted player keeps the seat (2026-12-13)**:
  the stand-for-busting mechanism comes off the room and the wire entirely.
  A busted player no longer cashes out onto a per-room stood list holding a
  seatless session, the table view's **Sit down** button the way back. The
  seat, the chips, and the session stay instead: `evictShortStacks` becomes
  `sitOutShortStacks`, flagging `p.away` at the hand start and skipping
  seats already out, and the player's own toggle — the sit-out rule that
  already existed — is the way back in. The wire loses the stood view: the
  snapshot's `stood: { chips, canSit }`, the roster's `status: "stood"` rows
  (now the `away` flag on the seated row), the stacks view's stood
  annotation, and `connectedPlayers`' third status — seated or watching
  alone. The admin protocol splits the old `adminStand` in two:
  `adminSitOut` sits a seated player out (mid-hand the sit-out folds the
  live hand at once, the toggle's own path), and `adminEndSession` keeps
  the standing semantics — `standUp`'s cash-out, the seat's grace lapsing,
  a seatless session dropping — under the sessions view's "End now". An
  admin top-up lands on the seated stack and syncs live, but no longer
  un-sits the seat on its own, and `resetAll` counts seated players alone.
  The client drops the Sit down control, its chips note, and the
  "(standing)" suffix with the mechanism; the CSS the dimmed `tr.stood` and
  the `.sitDown` face. Tests re-pin the seat: the lobby's busted rejoiner,
  roster, and snapshot tests read the flag instead of the stood list, the
  protocol's sit-down test becomes the sit-out's (the seat stays, the
  top-up lands, the toggle brings it back, and the hand starts on it), the
  admin's stand tests split sit-out from end-session, and the harness's
  `emit` grows a bounded wait — a renamed-out message fails the test
  instead of hanging the suite. README carries the new protocol rows and
  the rules' busted-seat rewrite; NOTES the entry, gotcha 10 struck dead,
  and gotcha 14's stood socket gone. 230 tests, lint clean.

- **The chat feed merges across snapshots (2026-12-13)**: the chat pane
  stops losing its history under game spam. `applyState` split the
  server's one log into the two feeds by replacing each tail wholesale —
  and a snapshot only carries the combined log's last `snapshotLog` (30)
  lines, so every snapshot evicted the pane's chat lines the combined log
  had rotated out, undoing the very thing the feeds' split existed to
  prevent. The chat now merges instead: the pane's lines stay, the
  snapshot's missing lines join as the catch-up (a line keys on its
  `at`+text, so none doubles), the feed sorts by arrival — a catch-up
  line older than the newest lands in its place, not after it — and its
  own cap of fifty still holds. Lines carry the table they landed at
  (tagged in `applyEvent`, client-side only — no wire change), so a move
  to another table still starts the feed over rather than mixing two
  tables' talk into one window. The game log keeps its wholesale tail; a
  duplicated live push in the chat now stays until the cap evicts it,
  the rarer evil of the two. The state test grows the merge's pins: a
  chat-less tail leaves the talk alone, the catch-up joins without
  doubling, an older catch-up line sorts into its place, and the move's
  snapshot starts the feed over. 230 tests, lint clean.

- **The show log line names the cards (2026-12-13)**: the uncontested
  win's show no longer logs a bare "Ann shows" — `setShow`'s log line
  carries the winner's hole cards in the engine's own notation ("Ann
  shows As Kh"), the same two-character rank+suit the street lines
  already join. `setShow` runs after the fold, so the player's hand is
  the two real cards by construction (the drawable guard passed above).
  The lobby and protocol tests pin the full line now, read off the
  winner's own snapshot rather than a shape-only regex. 229 tests, lint
  clean.

- **The win's Show goes back to a plain button, and reads "Show cards"
  (2026-12-13)**: the uncontested win's Show button no longer takes the
  action column's whole height — a lone `.btnShow` rests at its content
  size (`flex: 0 0 auto`, centred in the column with `margin: auto 0`),
  a plain button rather than the area's full 228px block, and its label
  reads "Show cards". The phone's grid row and the landscape's wrapping
  row already kept it at content size, so they ride unchanged; the
  fill comment drops the Show from its lone-button list, and the
  client test's pin follows the new label. 229 tests, lint clean.

- **The winner goes back to plain green (2026-12-13)**: the psychedelic
  treatment comes fully off — the `winnerHue` keyframe and the pill's
  3s hue-rotate animation die with the reduced-motion query's stilling
  rule, and the Winner pill rests on the declared chip green it was
  born at (dark ink on green, bold). The seat box's edge was already a
  still green, and the render and the wire were never touched, so the
  seats test's pins (the class on at the result, cleared with the round,
  a split lighting both winners) ride unchanged. Comments in the CSS and
  `render.js` follow.

- **The lobby gains a connected players' column, and the feeds step aside
  (2026-12-13)**: the lobby is two columns now — the tables on offer on
  the left, and on the right the players who are here: `Lobby.
  connectedPlayers()` walks the session registry for every session holding
  a live socket and reports each with its table and what it does there (a
  seat, `watching`, or the stood bench), sorted by table then name; a
  session in the reconnect grace (socket detached, seat held) waits off
  the list. The list rides the registry's every push — `broadcastTables`
  emits a `players` event beside `tables`, and the `listTables`/
  `joinLobby` ack carries `players` alongside `tables`, so a page's first
  lobby view has both without waiting for a push. A disconnect now
  re-broadcasts too, so a dropped window leaves the column at once rather
  than at the grace's expiry. The client keeps the list in `STATE.
  players` (`applyPlayers`) and renders it in `#lobbyPlayers` — a matching
  dark panel, the count's hint on top, one row per player: the name bold,
  the table (cued for the watch and the bench) dimmed beside it. On the
  phone the two columns stack. And the feeds belong to the table now:
  `renderHeader` hides `#feeds` while the lobby stands, so the chat window
  and the game log rise with the first snapshot instead of sitting out
  under the lobby. 229 tests, lint clean.

- **The winner's cycle narrows to the medal (2026-12-13)**: the seat box
  stops stepping the colour wheel — the `winnerEdge` keyframes come off
  with their animation line, and the winner's box edge is a still chip
  green (border and 1px ring) again. The hue cycle rides the Winner pill
  alone: `winnerHue` still spins the pill's ground under the 3s clock, and
  the reduced-motion query now stills just the badge. The box keeps its
  `winner` class and its greens, so the seats test's pins (the class on at
  the result, cleared with the round, a split lighting both winners) ride
  unchanged. 226 tests, lint clean.

- **The aces go flat like the rest of the deck (2026-12-13)**: the three
  gradient aces join the solid-colour rest. The upstream notpeter faces
  drew each ace's big centre pip under a radial gradient — the suit
  colour fading to about two-thirds opacity at the edges — with blurred
  white "sheen" paths brushed over it, so the AC/AH/AD centres read
  glossy where every other card is flat ink. The centre pips now fill one
  solid suit colour (`#000000` for the club, `#df0000` for the heart and
  diamond, the same two the deck's other pips wear) and the sheen paths
  are gone; the AS was already solid — its ornate engraved spade is one
  black fill. The corner ranks, the small corner pips, and the back are
  untouched, and the vendored files keep their now-dead gradient/filter
  defs (no visible reference to any of them remains). Checked by
  rasterising the faces in headless Chromium: the AC's mid-tone sheen
  pixels fell from 3.5% of the card to 0.8% — the flat 7H's own
  antialiasing floor. No code moves. 226 tests, lint clean.

- **The winner's badge goes psychedelic (2026-12-13)**: the winner's green
  treatment cycles the wheel. From the result until the round resets, the
  Winner pill's ground spins a full hue rotation under a `hue-rotate`
  keyframe, and the seat box's edge steps the same wheel in six stops
  (red → amber → green → cyan → violet → magenta) through `border-color`
  and its 1px ring — both animations on one 3s linear clock, so the badge
  and the box pulse as one. The greens stay declared under the animations
  as the still fallback, and the reduced-motion query stands the cycle
  down with the cards' fade and flip: a still badge on plain green. The
  name stays white, just bolded; the render and the wire are untouched —
  the cycle is pure CSS off the `winner` class and the pill the seats
  already stamp. The seats test's title drops its "bold green" now that
  the colour moves. 226 tests, lint clean.

- **The result line names the hand, and the feeds go black (2026-12-13)**:
  two feeds changes. The message windows (`#messages`, `#chatLog`) drop
  their `#333` grey for the page's own black — the brightened kind colours
  and the per-speaker chat hues carry the read on `#000` now. And the
  result line stops naming the bare rank: it phrases the winning hand the
  way poker speaks it. `buildResult`'s `rank` rides `poker.describeHand`
  (a new `engine/evaluator.js` export, re-exported through the poker.js
  facade) over the winner's own cards — hole and board — phrasing the best
  five as "Pair of 8's", "Two pair, A's and 7's", "Three 8's", "9-high
  straight", "King-high flush", "8's full of 4's", "Four 8's", "Ace high";
  the wheel reads 5-high, a straight flush phrases its own suit's straight
  (not a higher off-suit run), tens read as 10, and a set that won't phrase
  (an uncontested win carries no rank at all, as ever; a fold's sentinel,
  an empty hand) falls back to the bare rank name. The snapshot's shape is
  untouched — `rank` stays the one display string it always was, the client
  never read it — so the wire and the render ride unchanged. Tests: the
  evaluator's describeHand suite (every type, the seven-card best-five
  picks, the wheel, the fallbacks) and the two lobby result texts re-pinned
  ("— Ace high", "— Ace-high flush"). 226 tests, lint clean.

- **The feeds brighten, and the chat goes per-user (2026-12-13)**: the game
  log's kind colours step up a band for readability on the dark windows —
  the join/leave/hand grey `#888` → `#aaa`, the action/street grey `#bb` →
  `#cc`, the error red `#ff6666` → `#ff8080`, the chat green `#ccffcc` →
  `#ddffdd` — and the result's gold stays, already the brightest colour the
  panes wear. The chat pane goes per-user: `renderChat` reads each line's
  speaker off the text (everything before the ": " the server's chat lines
  carry) and hashes the name to a hue (`chatColor` — `hsl(h, 65%, 72%)`,
  bright and distinct on `#333`), so every player at the table keeps one
  colour of their own across the feed; a line without a speaker keeps the
  plain chat green. The colours ride inline off the render — no wire change,
  the entry's text is all there is. The chat test grows the second speaker
  and pins the scheme: colours set and different between users, one colour
  for a user's lines, none for a speakerless line. 224 tests, lint clean.

- **The join gap's close (2026-12-13)**: the last birth-from-join went —
  and with it the case for the backlog's "password for an existing table".
  The join handler still ran `lobby.getOrCreate(tableName)` on whatever name
  the payload carried: the UI only ever joins registry names, but the stored
  `tableName` (localStorage) outlives a page closed onto a table since
  deleted, and the auto-resume join rebirthed a passwordless zombie table
  under the stale name — the player landing in an empty fresh room. The
  join now resolves against the existing registry only —
  `lobby.get(tableName) || lobby.get(HOME_TABLE)` — and the resolved name
  rides the bind, so a stale name falls back to the permanent home table
  and the snapshot carries the corrected name to the window. Tables are
  born only from the admin's create line (password and all) and the lobby's
  birth of the home table, which makes `adminSetTablePassword` pointless:
  the backlog item is struck, the home table's lock riding a boot-time
  `options.password` should it ever be wanted. Tests: the fallback's own —
  the stale seat lands home, the session binds home, the registry stays one
  row — and the six tests that took birth-from-join for granted (the
  mid-hand move, the name clash, the grace capture, the registry list, the
  Ghost Table close, the stand sweep's re-grown namesake) grow their tables
  through `createTable` now, the registry list's wait re-pinned on the
  seat rather than the row (the create's own broadcast lands first). The
  lobby's empty-registry hint rides along: the registry is never empty, so
  the beat before the first tables land reads "Waiting for the tables…"
  instead of inviting the player to name one and join to open it.
  224 tests, lint clean.

- **The network-race audit backlog's pass (2026-12-13)**: all six items
  the audit left open shipped, in the order the backlog took them.
  **The lost ack**: `emit()`'s promises carried no deadline — socket.io's
  acks have none of their own — so a connection dying between the emit
  and the ack hung the promise forever, the queue item spliced out of
  `pending` lost with it, and the action's button (its re-enable rides
  the ack) left disabled. The emit now carries `ACK_TIMEOUT_MS` (5s): at
  the deadline, down, the intent re-queues for the reconnect — its tag
  and its promise ride along, so the flush replays it behind the resume
  (`flushPending` passes the tag through, so a re-queue re-queues against
  the moment the intent was issued for); up, a synthetic `{ ok: false,
  code: "timeout" }` failure answers, logged once like any ack failure. A
  late ack after the re-queue is swallowed. **The join's stranded
  session**: `joinPlayer`'s nulls are the name clashes the pre-checks
  refuse — latent today — but the failure path ran after the session was
  bound and the old seat freed: it now cleans up after itself (the
  session goes, the socket leaves the room) instead of stranding a
  bound-without-a-seat session in the registry forever. **The feed's
  dedupe**: `applyEvent`'s `(at, text)` key swallowed genuine identical
  lines in the same millisecond (two "checks", two joins); the dedupe is
  gone — the feed keeps what the wire pushes, and the next snapshot's
  tail reconciles it (as it always did for duplicated pushes). **The
  sessions' reverse index**: `Sessions` grew `bySocketId` (socketId →
  playerId) — every handler's `me()` resolved a socket by walking the
  whole registry; the index answers in one step, and it follows the
  bindings (a rebind moves the entry, disconnect and delete clear it,
  each guarded by id so a newer binding's entry survives). **The dead
  repair**: `Table.stand()`'s `b.startIdx` decrement went — `startIdx`
  is the `Betting` constructor's own bookkeeping and nothing reads it
  after construction; the repaired pair is `hasActed` and `current`, and
  the comment says so. **The grace timer's room**: the disconnect
  handler's callback resolved `lobby.get(s.tableName)` at fire time —
  safe only because `Lobby.remove`'s sweep deletes every bound session —
  so a future path removing a room without a sweep would stand a seat up
  in a *re-created* namesake. The callback now captures the room it
  armed against, and the invariant is written down at both ends (the
  sweep's comment in `lobby.js`, the timer's in `handlers.js`). Tests:
  the wire's lost-ack pair (the synthetic failure up, the re-queue down
  riding the resume — the emit's timer under `mock.timers`), the forced
  seating failure's cleanup over a real socket, the no-dedupe feed (the
  identical lines land, the snapshot reconciles), the reverse index's
  binding walks, and the grace capture across an unswept remove (the
  lapse's stand takes the namesake's registry entry, not the other way
  round). B, F, A, and C were checked to fail against the unfixed code.
  223 tests, lint clean.

- **The network-race audit's three fixes (2026-12-13)**: an audit of the
  event/timer interleavings (the single-threaded server's races are all of
  that kind) cleared most of the board — the grace-vs-reconnect, the
  replaced sockets, the timer re-arm discipline, the server-authoritative
  actions, the mid-hand stand repairs — and shipped the three that were
  real. **The countdowns' clocks**: the snapshots' deadlines (`turnEndsAt`,
  `startsAt`, the escalation's `next.at`) ride the wire as server epochs,
  but the client ticks them against its own `Date.now()` — a skewed clock
  misread or froze every countdown. The `hello` now carries `now` beside
  the version, `applyHello` keeps the offset, and the render's three
  countdown targets convert through it (`clientTime`); the admin page's
  grace column was already relative (`graceLeftMs`) and needed nothing.
  **The stacks flush**: `writeFileSync` landed straight over the live
  file — a crash mid-write tore it, `load()` swallowed the corruption in
  silence, and the next settle rewrote it over the ghosts, minting every
  lost stack back to a buy-in. The flush now writes a side file and
  reaches the path by rename, and a corrupt file warns instead of
  failing quiet. **The offline intent queue**: intents buffered across a
  reconnect carried no memory of the state they were issued against — a
  fold meant for the hand that ended during the outage folded the hand
  that followed. Queued intents now tag the state they were issued against
  (the table always; the hand for `start`/`show`; the hand *and* the turn
  for an action), the flush drops what the resumed snapshot no longer
  matches — resolving it, so the button that queued it comes back instead
  of waiting on an ack that never comes — and the queue dies with the
  seat on the `replaced` and `table-gone` pushes (`clearPending`). Tests:
  the hello's clock over the wire, the offset-corrected seat and
  auto-start countdowns, the stale-drop/fresh-ride/table-ride queue runs,
  the queue's death with a replaced or vanished table, and the rename
  flush leaving no side file. 218 tests, lint clean.

- **The home table is permanent (2026-12-13)**: the default table
  ("House Table") is born with the lobby — `HOME_TABLE` exported beside
  `DEFAULTS`, the constructor's `getOrCreate` — and rides out every
  removal. The registry is never empty; the last player leaving or
  standing empties the room but leaves it in place — timers die, the
  registry rebroadcasts, the bound sessions stay (no sweep, no
  `table-gone`) — and the spared room syncs on its way out of the empty
  checks, so the seatless windows don't freeze on the last snapshot. The
  admin's close and delete refuse it with the new `home` code: after
  `not-found`, and the close's ahead of the `not-empty` count — the most
  specific answer wins. The `tables` rows carry `home` on every row, the
  admin page's home row goes Close and Delete dead under a "permanent"
  title (the server re-validates, same as the rest), and the busted
  rejoiner resumes the same room — the rebuild beat collapses; the room
  was never gone. One ordering wrinkle shipped with it: `Lobby.stand`
  re-syncs after its stood push, because the guarded remove's sync fires
  before the entry lands, and the stander's sit-down view would otherwise
  ride a `stood: null` snapshot. README carries the Run-it and rules
  bullets, the `tables` and `adminTables` rows' `home` field, the
  error-code row, and the close/delete and Room-options notes. Tests:
  the birth, the remove-that-spares, the refusals, the list rows, the
  wire-level refusals over real sockets, the `not-empty` pin moved to a
  seated non-home table, the last-player-stand sweep moved to a
  non-home table, the home stand's intact room and resumed re-seat, and
  the admin page's dead buttons. 214 tests, lint clean.

- **The admin gains a reset-all (2026-12-13)**: one toolbar button between
  Announce and Sign out — `adminResetAll` over the protocol, `lobby.resetAll()`
  behind it. The reset returns every player's history and balance to the
  default buy-in: the stacks file loses every entry — ghosts and all — and
  each seated and stood player's stack goes back to the engine's
  `DEFAULT_CHIPS` (a new named constant, now what `Player` itself buys in
  with), recorded in the store so the next settle, a re-seat, and a restart
  all agree with it. Every room that holds players logs ("The admin resets
  every stack to 1000 chips") and syncs, so the felt shows the fresh stacks
  mid-hand or not; empty rooms log nothing. The tables, the sessions, and
  any hand in flight live on — the reset chips, not the play. `StackStore`
  grows `clear()` (only a real wipe dirties the file), and the page's button
  reports the ack's count and refreshes the views. Tests: the store's wipe,
  the lobby's reset across rooms, the stood list, and a storeless lobby, the
  protocol's run over real sockets (the gate, the drift, the roster and
  snapshot sync, the file's fresh stacks, the rejoin resuming the reset),
  and the page's button with its not-admin turn. 212 tests, lint clean.

- **Password-protected tables are an option (2026-12-13)**: a table can
  carry a join password, set where the table is born. The room carries it
  (`TableRoom.password`, read off the room's own options like the blinds),
  `createTable` validates it — 1–64 characters trimmed, an empty or
  oversized one a refusal rather than an unlock — and the registry's row
  flags it `locked`: the flag only, the password never riding a `tables`
  row. The `join` handler gates the fresh joiner against it, seated or
  watching, compared in constant time by the admin gate's own `samePassword`
  (now exported): `password-required` for a missing one, `bad-password` for
  a wrong one. The gate answers before the seat checks — a wrong password
  is the more specific news — and a failed gate costs the old seat nothing.
  A session already bound to the table resumes without it: the reconnect,
  the moved window, and the stood player's sit-down ride the seat, not the
  gate. The client's lobby asks a locked table's password at the join
  (the registry's flag decides the ask; the name prompt still leads),
  remembers it per table in memory only — `STATE.tablePasswords`, never
  localStorage — rides it on the join, and forgets a refused one, so the
  next click asks anew; the row's name carries the padlock, as the admin's
  table rows and create line (a Pw field) do. Tests: lobby's create
  validation and the `locked` flag, the protocol's gate over real sockets
  (the two refusals, the free resume, the watch gated alike, the failed
  move costing the old seat), the client's ask/remember/forget, and the
  admin's create line. The password is in-memory by design: it survives
  the page session but not the reload, and a table's word changing under a
  remembered password self-heals through the bad-password forget. 208
  tests, lint clean.

- **The raise component loses its chrome, the player list grows a padding
  (2026-12-13)**: `.raiseBox` was one bordered unit — 0.25rem padding, a
  1px `--card-edge` border, and a faint white wash — and all three go: the
  controls now float bare on the felt, the component's flex column, gap,
  and fill shares untouched. The section comment says "bare of chrome" to
  match. `#playerList` grows `padding: 0 0.5rem 0.3rem` — the quadrant
  breathes off the felt's edges — on top of its existing `margin-top`.
  The reserve arithmetic (the 13.6225rem empty-box stand-in, the
  overlap's `min(-38px, …)` step) was probed against the padded component;
  the 0.5rem-shorter bare stack only slackens those holds, nothing jumps.
  CSS only, no test churn; 206 tests, lint clean.

- **The phone's hole cards ride the raise component's height (2026-12-13)**:
  when the chip slider and its buttons moved onto the cards' row, their
  probe-measured 167.56px stack made the row taller than the 22vw pair, and
  the cards floated centred in it — dead bands of box above and below the
  hand. The pair now scales up to the row: `#playerCards img` is a fixed
  7.2108rem (115.37px — the stack's 10.4725rem run through the deck's
  167:243 ratio), and the container's vertical padding goes (its edges are
  the cards' edges), so the cards' tops and bottoms ride the component's to
  the half-pixel at every phone width. The taller pair crowds the
  component, so the overlap deepens as the viewport narrows —
  `margin-left: min(-38px, calc(100vw - 441px))` keeps the component's
  inner width at ≈171px, above the preset trio's ≈170px content floor —
  and the narrowest phones (a new `max-width: 380px` query, the SE class)
  step the component's type down one more notch (buttons and caption to
  1rem, row gap to 0.2rem — the floor drops to ≈152px) with the overlap's
  shallower step behind it (inner width holds at ≈156px; at 320 the first
  card shows a ≈13px sliver, poker-hand fashion). The empty-box reserve
  loses its vw branch with the old width-driven cards: the full controls'
  height is now the one constant `13.6225rem` at every width. Landscape and
  desktop are untouched — the landscape query's 69px cards and 0.1rem
  "overlap" undo as before. Probed against the live server at 320, 360,
  375, 390, 412, and 600 (probe kept at
  /tmp/opencode/ppyou/cardalign-probe.js): the cards' tops and bottoms ride
  the component's within 0.25px, the component's rows fit their width and
  height at every width, the empty box holds the controls' height to the
  half-pixel, and no page overflow anywhere; the side-probe's 35 pins (the
  component to the cards' right at the box's inner edge, the grid beneath
  full-width, the landscape and 600×360 undos) all hold. CSS only, no test
  churn; 206 tests, lint clean.

- **The Winner pill rides the head row, beside the blind pills (2026-12-13)**:
  the green Winner title used to float above the seat box — absolutely
  positioned over its top edge, anchored by the box's `position: relative`,
  and demoted on the phone to a centred banner in the first row. It now sits
  in the seat data all along: `buildSeat` appends it to the head row after
  the blind pill (and after the timer and name), so it lights as a green pill
  at the head row's right end, next to the SB/BB buttons it used to hover
  above. The CSS drops the float — `.winnerFlag` is an inline pill
  (`flex: 0 0 auto`, the badge's type as before) — and `.seat`'s
  `position: relative` goes with it, the only anchor the float ever had; the
  phone query's centred-banner undo is gone, the pill reading the same at
  every width, with the badge-type step-ups (and the landscape undo) keeping
  their sizes. Tests re-pinned: the structure test's box children are the
  cards and the data column alone, and the winner test pins the pill into the
  head row. 206 tests, lint clean.

- **The dealer row is gone — the start control rides the status line, the
  toggle the header (2026-12-13)**: `#main`'s first row was the dealer's
  controls alone — the Start hand button and the waiting hints on its left,
  the Sit out toggle pinned to its right — a 3rem band that sat above the
  felt empty for the whole hand, and the felt's DOM began with a row of
  nothing. It is dismantled: the dealer's Start control (with the auto-start
  countdown) and the waiting status now ride the game status line above the
  board cards, where the table's voice already lives, and the Sit out / Back
  in toggle rides the header beside Leave — the seat's state, next to the
  other seat control, out of the felt's way. In the client, `renderDealer`
  is gone and `renderStatus` grew into the sig-guarded renderer it replaces:
  the watch's "Spectating…" leads (the spectator's line reads the watch, not
  the table's status), the waiting branch carries the dealer's gate (the
  same live-seat and held-seat rules the row kept — no Start control the
  server would refuse by name, the hint naming the reconnecting seat or the
  players), and `hintFor` shrinks to the showdown note and the "…to act…"
  line; `dealerSig` becomes `statusSig`, widened to cover the legal, stood,
  and spectator states the line now renders. The header's `renderHeader`
  owns the `#away` button (label, title, and the away intent as before, off
  the seated seat alone). The felt's first row is the table itself. Tests
  re-pinned one for one: the dealer test pins the Start control and the
  countdown on the line and the toggle in the header, the sit-out test the
  header toggle's flip and intent, the status-line and stand tests the
  waiting hint's new shape ("Waiting for players…" where "Waiting…" was),
  and the links test the header's fourth child. Probed against the live
  server at 1280 and 390 (probe kept at
  /tmp/opencode/ppyou/dealerrow-probe.js): the dealer area is gone from the
  page, the header's children are conn/tableInfo/leave/away, the line
  carries the Start button and its ticking countdown, the toggle flips and
  the line falls to the waiting hint while sat out, and no overflow at
  either width. One honest wrinkle: the line stretches to the control's
  height (32px with the Start button, ≈19px for a plain hint), so the felt
  moves a dozen pixels across the waiting→inhand boundary — within a hand
  it still holds still, and the phone already moved there. 206 tests, lint
  clean.

- **The raise component rides the cards' row on the phone (2026-12-13)**:
  on the phone's folded layout the chip slider and its buttons — the whole
  raise component, caption and track, pot presets, and All in — now sit to
  the right of the hole cards and take the rest of that row, with the
  Check/Call, Raise, Fold grid falling beneath full-width. The move is CSS
  alone: `#playerButtons` dissolves (`display: contents`) in the 600px
  query, promoting its two halves to the player box's own flex items, and
  `order` does the rest — the component (`order: 1`, `flex: 1 1 0`, basis 0
  so it always packs onto the cards' line and then grows into all of it)
  beside the cards, the identity arm behind it (`order: 2`, shown only when
  stood or spectating, when the component is away), and the actions' grid
  last (`order: 3`, `flex: 1 1 100%` forcing its own row). The child
  combinator was the first wrinkle — the promoted halves are still the
  area's DOM children, so the promotion rules answer `#playerButtons
  .raiseBox` / `.actCol`, not `#playerBox > …`. The no-jump reserve had to
  move with the box: `#playerButtons:empty`'s min-height dies with the
  dissolved box (an empty area contributes nothing to reserve), so
  `#playerBox:has(#playerButtons:empty)` reserves the full controls'
  height instead — `max(32.06vw + 3.69rem, 13.6225rem)`, the content-box
  sum of the gap and the grid's taps beneath the taller of the cards'
  ≈32vw height and the component's probe-measured 167.56px stack. The
  landscape query (which trails and wins the 600×360-class overlap) undoes
  the promotion — `display: flex` back on the area, both halves' `order`
  and `flex` reset, the box-wide reserve zeroed in favour of the area's
  own 15rem — so the landscape keeps its wrapping row beside the shrunken
  cards. Probed against the live server at 320, 390, and 600 (and the
  844×390 and 600×360 undos, and desktop): the component shares the cards'
  row and lands on the box's inner right edge at every width, the grid runs
  the box's full inner width beneath, the empty box holds the controls'
  height to the half-pixel (227.55 vs 227.55 at 320 and 390, 260.95 vs
  260.98 at 600), and no page overflow anywhere. 206 tests, lint clean.
  The probe is kept at /tmp/opencode/ppyou/side-probe.js.

- **Cleanup pass (2026-12-13)**: the dead-weight and stale-note sweep, end to
  over engine, server, client, css, html, and both docs. Gone:
  `Betting.legal()`'s `"fold": true` — nothing ever read it (the client draws
  the Fold button off `legal`'s presence alone, the sims read `.call`/
  `.check`), and the client test's fake payloads dropped the key to match the
  real shape; `server.js`'s orphaned `DEFAULTS` re-export (the tests take it
  from `lobby.js`, the README's Room options row reworded); and `standUp`'s
  unreachable final `else this.sync()` — a showdown ride lands in the
  `!inHand` branch, which already syncs, and the note moved there. Guarded:
  `nextHand`'s and `standUp`'s `this.lobby.remove` now ride `if(this.lobby)`
  like `beginHand`'s — the seat-vs-connection audit's "also noted, unfixed"
  pair, closed (its third note, seat swaps with an away seat, went with the
  swap feature's removal). Notes: the README's `"Back to lobby"` reads
  `"Leave"` (the button's label a while back), and render.js's stale "status
  line beside the chat input" comment says the felt — the line moved up onto
  it. Audited and found clean: every class and id in the three stylesheets is
  used by the html or the client (no dead CSS), no TODO/FIXME markers, the
  snapshot's `dealer` and `you.seat` are live (the protocol tests pin both),
  and `state.js`'s `me()` is pinned by the client test. One thing outside the
  repo: the local `stacks.json` (gitignored dev data) carries a few hundred
  ghost entries from probe runs — the /admin stacks browser is the tool for
  clearing them. 206 tests, lint clean.

- **The sit-out (away) feature (2026-12-13)**: a seated player sits out the
  rounds without leaving the game — the seat, the chips, and the session all
  stay. `Player.away` is the engine's flag: `blinds()` posts to the live
  seats beside the button (two live seats keep the heads-up shape when the
  button itself is live, otherwise the blinds post to the first two live
  seats left of it, and one live seat posts none), `deal()` skips the sitter,
  and the preflop lead is measured from the big blind's seat (`Table.bigIdx`,
  set every hand) instead of the nominal `button+3` — a sitter between the
  blinds and the button could have landed the lead on it. The room's
  `setAway` toggles the flag: mid-hand the toggle out folds the live hand at
  once (the action's own `act` path when it was the seat's turn, the street's
  `evaluateStreet` repair otherwise, the fold-down riding `onHandOver`), and
  the start gate counts live seats alone — `canStart`/`startRefusal` filter
  on `!p.away`, the disconnect handler's `cancelStart` spares a sitting-out
  seat (its toggle re-arms the countdown itself through `setAway`'s own
  cancel-then-schedule), and `standUp`'s waiting branch counts the live ones.
  The protocol grows the `away` intent (`{ away }`, idempotent, `not-seated`
  off a seatless session) and `players[].away` on the snapshot; the client
  grows the Sit out / Back in toggle at the dealer row's right end for every
  seated player, the dimmed sitter seat box with its "sitting out" status,
  and blind pills that mirror the engine's sitter-aware `blinds()`. Finishing
  it surfaced two bugs the protocol test caught: `scheduleStart` synced only
  when it armed, so a table its gate had emptied (or refused) never pushed
  its `waiting`/`startsAt: null` state — the refusal syncs too now, which is
  the single funnel `nextHand`, `setAway`, `standUp`, and the join all ride —
  and the test's "sitter's own view" block watched the stream of the player
  who had already come back in. The README's rules, lifecycle bullet,
  protocol table, and `state` row carry the feature. 206 tests, lint clean.

- **The screen stops jumping as the turn passes (2026-12-13)**: every action
  click used to resize the felt and spring the whole stack — three culprits,
  probed against the live server (probe kept at /tmp/opencode/pp-jump*.cjs).
  The felt's own resize was the status line: it hid itself the moment the
  controls took over, so `#main`'s height (and its oval's curve) rode the
  turn — 385px on your turn, 407.2px the next, on every action, both
  viewports. The line now keeps its row on the felt empty (a 1.2rem
  `min-height`), never hidden; renderStatus only swaps its text. The phone's
  second jump was the player box: the folded action area emptied to zero and
  the box dropped 216px, quadrant and chat with it — `#playerButtons:empty`
  now holds the measured control block (13.5rem on the phone, 15rem in the
  landscape query, which trails and wins the overlap). The third was the
  feeds: the base's `flex: 1` (basis 0) owned the phone's stacked column and
  sized each window to its content, so the stack grew a line taller with
  every logged action — `flex: 0 0 auto` puts the declared
  `max(3rem, min(25vh, 100dvh − 590px))` back in charge. Probed across turn
  changes at 1280×900, 390×844, and 844×390: the felt, the player box, the
  quadrant, and the footer all hold to the half-pixel (366 vs 365.6,
  253.2 vs 252.8). The status-line tests re-pinned off `hidden` onto the
  empty row. 189 tests, lint clean.

- **The phone's seat step-up takes another 20% (2026-12-13)**: the seat
  box's pair of hole cards and every font beside them step up another 20%
  on the phone: the tiny cards 36×53 → 43.2×63.6 (their own ratio riding
  along), `.seat`'s font 0.96rem → 1.152rem — the em-sized name and stack
  ride it — and the absolutes carry the step by hand: the total
  1.02rem → 1.224rem, the dealer disc 0.7rem → 0.84rem, the blind pills
  0.65rem → 0.78rem, and the Winner banner 0.9rem → 1.08rem. The
  landscape query, which trails the phone's and wins their overlap (the
  600×360-class phone), undoes the badge step so the compressed seat
  keeps its base sizes. CSS only, no test churn: probed against the live
  server mid-hand — at 390 the cards compute 43.2×63.6 with the name
  23.04px, the chips 23.96px, the total 19.58px, and the badges
  13.44/12.48/17.28px, the name uncut; at 844×390 and the 568×320
  overlap the compressed seat is unchanged (cards 24×35, seat font 12px,
  badges at base). 189 tests, lint clean.

- **The seat's head row spans its box (2026-12-13)**: the seat name was
  capped at 7.5rem (4.5rem in the landscape query) and ellipsized while
  the bordered box still held empty space to its right — the data column
  never grew past its content. The fill moves to the base `.seatData`
  rule (flex 1 1 0; the phone query's duplicate goes with it), and the
  name takes the head row's slack instead of a cap: the row spans the
  box, the turn clock and the blind pills riding its right edge, and a
  name ellipsizes only when the cell truly runs short — the title still
  has the long ones. CSS only, no test churn: probed against the live
  server with two long names seated (Bartholomew, Alexandria) — the data
  column, the head row, and the rightmost pill all land on the box's
  inner right edge at 1280, 390, and 844×390, both names uncut at every
  width. 189 tests, lint clean.

- **The winner's Show replaces the muck/show choice (2026-12-13)**: the
  muck button made no sense — all the table ever needed was the win's
  Show. The whole choice goes: the `muck` intent, `you.muckable`,
  `players[].mucked`, and the "mucked" seat flag with it. What stands in
  its place is narrower: a contested showdown keeps auto-revealing every
  live hand with no button, and an uncontested win (everyone else
  folded) — the one case that revealed nobody — now hands the winner a
  lone green **Show** button. The server's `setShow` takes the winner's
  show once (`you.showable` gates the button: showdown, `byFold`, a live
  hand, not yet shown), logs "Ann shows", and reveals the winner's hand
  to the table through the room's `shown` set, which `beginHand` clears
  with the next hand; refusals are `no-hand` (wrong phase) and `rejected`
  (the folder, the contested reveal, the second show). The client's
  toggle collapses to the lone btnShow off `you.showable` alone, the
  status line stands down for it as before. Pinned by the fold test (the
  winner's show, the folder's refusal, the button stepping aside), a
  lobby room test (the contested showdown's silent reveal and its
  refusals, the shown set's reset), a protocol test (the intent over
  real sockets — the waiting gate, the fold-driven uncontested win, the
  reveal landing in the folder's view, the once-only refusal), and a
  client test (the button, its intent, the plain hint without the flag).
  189 tests, lint clean.

- **The raise component fills its unit too (2026-12-13)**: the right
  column takes the actions' column's treatment — the slider row, the
  preset trio, and All in share the unit's height evenly and run its
  full width (`flex: 1 1 0` on `.raiseBox > *`, the unit's
  `justify-content: center` going with it), the slider filling its row's
  height beneath its caption. Leveling the shares took a wrinkle: the
  buttons here are content-box, and All in's border and padding sat atop
  its zero basis, starting it 7.2px ahead of the two bare rows — and
  box-sizing does not help, Chromium resolving a flex basis outside it.
  So the bare rows wear the buttons' own chrome transparent (a 2px
  border — the UA's own width — and the buttons' 0.1rem vertical
  padding), and all three start level: 70px rows at 1280, the presets
  filling their row's 62.8px content. The auto-height foldings keep
  their shapes — the phone's rows content-sized with the 44px taps, the
  landscape's slider row on its 9rem basis; overflow clean at all three.
  CSS only, no test churn: probed against the live server on the actor's
  turn. 192 tests, lint clean.
- **The actions' column fills its container (2026-12-13)**: the Check
  *or* Call, Raise, and Fold buttons were content-sized (32px each, the
  stack centred in the column's 228px) — they take the container whole
  now: `.actCol > button` wears `flex: 1 1 0`, so each button runs the
  column's full 156px width and takes an even share of its height
  (73.33px each, the stack flush top to bottom), and a lone button (the
  sit-down control, the muck/show choice, the short-shove All in) takes
  the whole of it. The fill is the vertical column's: the landscape
  query, which folds the column to a wrapping row, undoes it back to
  content-sized buttons, and the phone's grid ignores flex on its items
  — the thirds row keeps its 44px taps. CSS only, no test churn: probed
  against the live server on the actor's turn — 156×73.33 buttons flush
  top to bottom at 1280, the thirds row and the landscape row unchanged,
  overflow clean at all three. 192 tests, lint clean.
- **Every button wears the Leave's corners (2026-12-13)**: the quiet
  tier's 4px radius moves onto the base `button` rule in `base.css`, so
  every button in the app — the lobby's Join and Spec, the dealer's Start
  hand, the poker buttons and the raise component's presets and All in,
  the chat's Say, the back office's controls — rounds the same 4px as the
  Leave and the seat swap always did, and `.btnQuiet`'s now-redundant
  radius goes with the comment saying the corners come from the base.
  CSS only, no test churn: probed against the live server — the lobby's
  pair, the whole seated set (Leave, Call, Raise, Fold, the presets, All
  in, Say), and the back office's Sign in all compute to 4px. 192 tests,
  lint clean.
- **The action area splits into two columns (2026-12-13)**: the player
  box's action area no longer stacks everything down one narrow column —
  `renderActions` builds an `actCol` carrying the actions themselves
  (Check *or* Call, Raise, Fold; the lone All in short of a raise range,
  the lone Muck/Show at a showdown, the stood's sit-down view and chips
  note) and, when the stack can raise, the bordered `raiseBox` component
  (the slider with its caption, the pot presets, and All in) as the
  area's right column, taking the slack so the slider runs long. The
  phone query sheds its `:has(.btnRaise)` grid gymnastics for the pair:
  `.actCol` folds to one row of thirds with the component beneath as the
  full-width row, and the landscape query wraps the column back to a row
  with the component riding beside it — its caption undo now a plain
  selector winning on source order, the last `:has` in the stylesheet
  gone with it (gotcha 15). Tests: the pair's order and the
  column's contents on a faced bet, and the lone column standing alone
  short of a raise range. Probed against the live server on the actor's
  turn: at 1280 the column holds its 156px, the component rides to the
  row's end (the slider 757px long), both stretch the area's full
  228px; at 390 the thirds row keeps its 44px taps and the component
  drops beneath; at 844×390 the component rides beside the folded
  column with the caption back above the track; at 568×320 — the one
  spot both queries match — the landscape undo still wins; overflow
  clean at all four. 192 tests, lint clean.
- **Every seat's name and stack step up (2026-12-13)**: the you-box's
  louder type goes universal — the name reads 1.25em and bold and the
  stack 1.3em on every seat, so the quadrant's identities announce
  themselves instead of yours alone. The step-up moves off the `.seat.you`
  overrides onto the base `.seat .seatName` / `.seat .seatChips` rules
  (em throughout, so the phone's and the landscape's smaller seats still
  step it down with the box); the winner's bold-name rule stands, now
  simply agreeing with the base. The you-box's own standout is the accent
  edge, ring, and wash alone. CSS only, no test churn: probed against the
  live server — both seats compute to 20px/700 names and 20.8px stacks at
  1280, 16px/16.64px at 390, names white throughout, overflow clean.
- **The player box goes edgeless (2026-12-13)**: the cards-and-actions area
  gives up `ca76da4`'s you-box treatment — no accent border, no one-pixel
  ring, no wash — and takes no `--card-edge` fallback either, by request:
  the dark card face, the radius, and the soft card shadow stand alone, so
  the cards and the actions sit on a plain dark panel against the felt.
  The quadrant's own seat box keeps the full treatment (accent edge, ring,
  wash) along with its louder name and stack, so `--you-wash` lives on for
  the seats. CSS only, no test churn: probed against the live server —
  the playerBox computes to a `none 0px` border, no accent in its shadow,
  no background image, face and shadow intact; the seat keeps edge, ring,
  and wash; overflow clean at 1280 and 390.
- **Your own seat box reads first (2026-12-13)**: the name and the chip
  count step up in size on your box — the name 1.25em and bold, the stack
  1.3em — riding the accent edge and wash that were already there. `em`,
  so the phone's and the landscape's smaller seat type steps the pair down
  with the box; the name stays white like every other's. CSS only, no test
  churn: probed against the live server with a rival seated beside you —
  20px/20.8px against the rival's 16px at 1280, 16px/16.64px against
  12.8px at 390, no overflow at either.
- **The lobby rows cue the blind escalation (2026-12-13)**: an escalating
  table's row carries the schedule's trigger beside the blinds — "↑N rounds"
  or "↑N minutes", a one taking the singular — accent-blue like the header's
  countdown to the next level, with the full schedule still in the blinds
  cell's title and a static table's row bare. The phone's min-width shed
  takes the new cell. Tests: the cue's wording on both units and the
  singular, and the static table's bare row.
- **The lobby's rows carry a Spec button (2026-12-13)**: the watch has a way
  in from the lobby itself. Every row's Join is joined by a second, quieter
  Spec button — the same name prompt, the same join, with the spectator flag
  on the payload and in the stored identity — and since a spectator takes no
  seat, the cap that silences a full table's Join leaves Spec lit. The pair
  keeps the row's right end (the first button takes the slack; auto margins
  on both would split the free space between them). Tests: the row's button
  pair, the Spec join's payload and flag, and the full table's lit Spec.
- **Escalating blinds (2026-12-13)**: the backlog's last blinds option, as a
  per-table schedule. `poker.js` grew `parseLevels` (a `"10/25, 15/30"`
  string or `[sb, bb]` pairs — whole blinds, small no bigger than big, one
  bad pair sinks the schedule) and `parseEscalation`
  (`{ unit: "rounds" | "minutes", every }` — rounds whole, minutes any
  positive number so a test can shrink a minute to milliseconds). A `Table`
  with `levels` opens on the schedule's first pair (whatever `sb`/`bb`
  said) and carries `levels`/`escalation`/`level`; `setLevel(idx)` clamps
  and moves the posted blinds, and `blinds()` posts them as ever — the
  engine never decides when. The room does: `beginHand` computes the level
  (hands: `floor(round / every)`; minutes: wall clock since the room's
  `createdAt`) and the rise is logged ("The blinds rise to 20/40") before
  the hand's own line. The last level holds. The schedule's view rides the
  snapshot and the registry as one `escalation` field — `{ unit, every,
  levels, level, next }`, `next` carrying the next level's opening hand or
  wall-clock minute (`at`), `null` at the schedule's end — and the header
  draws it: "level 2/3, next 30/60 in 42s" (the countdown rides the generic
  `data-countdown` tick) or "…at hand 3"; the lobby row carries the
  schedule as the blinds cell's title.
- **The admin creates and deletes tables (2026-12-13)**: `adminCreateTable`
  — name, bare blinds, a `levels` schedule, and an `escalation` trigger —
  validates through `Lobby.createTable` (a refused payload leaves no table
  behind; a taken name answers `exists`), and `adminDeleteTable` removes a
  table seated or not: `Lobby.deleteTable` settles the stacks first
  (`persistStacks`, the same cash-out a stand gives — mid-hand wagers are
  dead money), then `Lobby.remove`'s sweep drops the sessions and steps
  every bound window back to the lobby on `table-gone`. The empty-only
  Close stays beside it. The page's Tables section grows a create line
  (name, SB/BB, schedule, trigger with a 1-minute default) and every row a
  Delete button; an escalating row's blinds cell reads "20/40 (2/3)" with
  the schedule in its title.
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
- **192 tests, lint clean.** `npm test` (node --test), `npm run lint`,
  `npm start` → http://localhost:8442. Engine + socket tracing: `DEBUG=1`.
- **The seat quadrant above the chat (2026-12-13)**: the player info boxes
  leave the player box for a section of their own. `#playerList` stands in
  the page between `#player` and the footer's chat — its own full-width row
  on every layout — as a three-column CSS grid of seat boxes: a full nine
  reads as a 3×3 grid, shorter tables fill fewer cells. The cap and
  `overflow-y` are gone (nine boxes sit whole, no scrolling), and so is the
  reparenting — `placeSeatList`, the `matchMedia` wiring, and the test
  harness's matchMedia stub all retire with the two-homes trick; the HTML
  carries the one home. `renderSeats` hides the quadrant while there is no
  snapshot. `.seat` sheds its fixed min/max widths (the grid cells size it)
  and gains `position: relative` — the anchor the winner's floating title
  always meant to hang from. The phone and landscape queries keep the grid
  and only compact the boxes. The client test pins the new home: the box's
  two children, the section between player and footer, the hidden toggle,
  and nine boxes at a full table.
- **Seat cards lead the box (2026-12-13)**: the quadrant's seat boxes flip
  their shape at the user's word — the cards were too small and buried in
  the foot row. `buildSeat()` grows a `.seatData` column: the hole cards
  hold the left of the box in their own `.seatCards` column (fixed, never
  squeezed) and every field — identity, money, status & swap — stacks to
  their right. The `tinyCard` steps up 36×52 → 52×76 (the deck's 167:243
  ratio held), the phone's 24×35 → 30×44 and the landscape's 18×26 →
  24×35; the phone query's two-line fold is undone back to the same
  cards-left shape, the data column on `flex: 1 1 0` (basis 0, so it never
  wraps underneath the cards) with its rows wrapping inside the cell, and
  the landscape query's row-fold gap goes. The structure test pins the new
  shape: the box's children are the winner flag, the cards, the data
  column; the foot row is status and swap only.
- **The pot centered below the board (2026-12-13)**: the plaque was
  absolute-parked in the felt's lower-right corner on the desktop and only
  flowed centred under the board on the phone — two shapes for one object.
  `#table` becomes a centred column (board cards on top, `#pot` a line
  beneath, `margin-top: 0.25rem`), so the plaque rides its own centred row
  under the board on every layout; `#gameCards` takes the column's full
  width with the cards centred inside. `#main` loses the `position:
  relative` that only anchored the corner, and the phone (`flex-wrap`,
  static re-positioning) and landscape (corner undo) queries lose their
  pot rules — one shape means nothing to undo.
- **The quadrant's grid follows the player count (2026-12-13)**: the
  browser layout was a fixed three columns whatever the table's size.
  `renderSeats` now stamps the snapshot's player count on the quadrant
  (`#playerList`'s `data-n`, cleared with the snapshot), and the CSS picks
  the shape per breakpoint off the stamp: above the line an even count lays
  out in two columns, an odd one in three — capped at the player count, so
  a lone seat is its own row, not a lonely box in a three-wide grid (a
  full nine still reads 3×3). On the phone the quadrant restacks to one
  row per player up to four, two columns from five on; the phone rules
  carry the `:is([data-n=…])` specificity of the base's scheme so every
  stamp is answered on both sides of the line and nothing leaks across.
  The quadrant test pins the stamp (the count on the element, the empty
  string standing down with the table).
- **The log and chat split (2026-12-13)**: the footer's one feed became two
  sections. `STATE.chat` is a feed of its own — `applyState` splits the
  server's single log tail by kind, `applyEvent` routes live lines the same
  way — each capped at 50 independently, so game spam no longer evicts chat
  history. The footer grew a `#feeds` row: the game log (`#messages`) on the
  left, the chat (`#chatLog`) on the right, both scrolling windows the same
  size — the two start level with each other; the chat's input row rides the
  footer's top row beside the game status line (the "…to act…" text), the
  input on the status line's level rather than sinking the chat window
  beneath it. The phone query stacks the feeds (log above, chat below), and
  the landscape query keeps both at their 3rem peeks. `renderChat()` draws
  the chat newest-first with its own change signature; the state test pins
  the split and a new test pins the chat pane.
- **The seat list beside the controls (2026-12-13)**: the felt ring retires.
  On the full-screen layout the seat list stands in the player box to the
  right of the hole cards and the action column — a scrollable column capped
  at the cards' height (228px) — while the phone keeps it between the cards
  and the buttons; `placeSeatList` now parks it in `#playerBox` on both sides
  of the 600px line, and the ring's absolute rim geometry (the twelve
  `nth-child` slots, the pointer-events pass-through, the 768px tightening
  query that only existed for rim-pinned seats) is gone. The turn clock moves
  to the right of the player's name: a dedicated `role="timer"` span in the
  seat's head row, ticked in place by `renderTimers` and hidden for every
  seat but the actor, out of the foot row's status. The table cards grow:
  the board's cards from `min(90px, 17vw)` to `min(110px, 17vw)` (the
  reserved river height follows, 8.2rem → 10.3rem desktop, the phone's
  min-height reserve to `min(160px, 24.7vw)`), and the seat cards lose their
  30×44 ring override to the full 36×52 `tinyCard` (the phone's list backs
  step up 17×25 → 24×35, the landscape query caps the list at the shrunken
  cards' height). `#playerBox` wraps, so a narrow desktop window drops the
  list below the cards and controls rather than squeezing them.
  *(Superseded the same day — the list stands in its own quadrant above
  the chat; see the entry above.)*
- **The phone's compact table (2026-12-13)**: the compact-table backlog
  shipped in full — the seat list changes homes across the 600px line
  (`placeSeatList` in render.js's `initDom` stands it in the player box
  beside the hole cards on the phone, back on the felt's ring on the
  desktop), the seat rows fold to two compact lines in a height-capped,
  self-scrolling list, the felt shrinks to a band barely taller than the
  board cards, and the interface rides up: the section margins halve, the
  seated header folds its identity onto one line, the raise grid folds from
  four rows to three (`:has(.btnRaise)` — Check/Call, Raise and All in
  share the first; the slider with its caption beside the track and Fold
  the second; the presets the third), and the log becomes the stack's shock
  absorber — `max(3rem, min(25vh, 100dvh − 590px))`, a peek on the SE that
  grows back to the full log on roomier phones. 390×844 and 360×800 now fit
  mid-hand exactly (scrollHeight = the viewport, the 25vh log intact);
  320×568's action row and chat sit above the fold with the fold landing in
  the log. Every portrait tap target is thumb-sized (the fields joined the
  2.75rem set); overflowX is 0 across the sweep. Desktop is pixel-identical
  and the landscape query's undos hold. The backlog section at the bottom
  carries the itemized writeups.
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
- **UI cleanup backlog: all fourteen items shipped (2026-12-12).** The action
  buttons carry role classes instead of positional selectors; `css/base.css`
  (linked first from both pages) carries the shared shell and the design
  tokens; `client.css` is re-sectioned functionally; the seat ring is the
  felt's own absolute footprint inside `#main` instead of the −17.2rem
  magic-number lift — and its transparent body passes clicks through, which
  also un-blocked the dealer's Start button; card backs carry a `cardBack`
  class; the player box joined the seats' dark-card language; the log
  scrolls; the lobby Join and the seat swap share a quiet `.btnQuiet` tier;
  `:focus-visible` rings, a `prefers-reduced-motion` guard, `role="timer"`
  countdowns; and below 600px the ring becomes a vertical seat list with a
  wrapping header. The pure refactors were verified pixel-identical and the
  visible ones against a geometry probe (no horizontal overflow at 1280,
  800, or 390px, a full nine-seat ring included).
- **Status line + fold-sentinel fix (2026-12-12)**: the game status text
  (Waiting…, "Ada to act…", Next hand soon…, Spectating…) left the player
  box's button row for `#statusLine`, a quiet line parked above the chat
  input — same rule as before: it shows only when the action row has no
  controls, and a stood player's chips note stays with the Sit down button.
  And the fold bug: `Player.fold()` leaves a `["Fold", 0]` sentinel on the
  hand, and the snapshot forwarded it as a real two-card hand, so the client
  drew `images/Fold.png` (broken) at the showdown reveal; `drawableHand()`
  in `server/lobby.js` now sanitizes both `players[].hand` and `you.hand`.
- **Uncontested wins show no hand (2026-12-12)**: when the last live player
  takes the pot because everyone else folded (or left mid-hand), the engine
  flags `Table.byFold` and the server treats the "showdown" status as
  uncontested: `buildResult` carries no rank (the log reads "Ann wins 105
  chips", never "— Pair" from cards nobody saw), and the snapshot withholds
  the reveal — the winner's cards go to nobody but the winner (their own
  `you.hand`). `evaluateStreet`'s `live.length <= 1` branch is the single
  place the flag is set; `reset()` clears it.
- **Winner light (2026-12-12)**: the winner's seat box lights bold green —
  edge and name — and a "Winner" title floats above the box (centred on its
  top edge; on the stacked mobile list, where nothing floats, it joins the
  box's first row as a centred banner) (`.seat.winner` / `.winnerFlag`) —
  from the result until the round resets. The client keys
  it on `result.round === s.round`, so the aged-out result after
  `nextRound` drops the light on its own, with no server change; split pots
  light every winner and uncontested wins light too (the result names them).
- **Seat foot order (2026-12-12)**: the cards lead the seat's foot row
  (hard left, never shifted); the status — folded, the turn clock — and the
  swap button flow to their right.
- **Bigger hole cards (2026-12-12)**: `#playerCards img` is 142px wide —
  twice the cards' natural 71×96 — in a 192px-tall column. On phones the
  options column narrows accordingly; a media-query step down is an easy
  follow-up if it squeezes. *(Superseded twice over: the SVG deck's
  167:243 ratio took it to 132px, and the action column's 228px growth
  below took it to 156px.)*
- **Player box side-by-side (2026-12-12)**: `#playerBox` is a flex row —
  the hole cards hold the lower-left in a fixed 96px column
  (`#playerCards`), the action options (`#playerButtons`, `flex: 1`, wrapping)
  flow to their right in the same box. The wrapper row around the buttons is
  gone; the ids the renderer and tests use are unchanged.
- **SVG card deck (2026-12-12)**: the 53 card PNGs are gone — faces are
  vectors now, so cards stay crisp at any display resolution. The deck is
  notpeter/Vector-Playing-Cards (public domain / WTFPL), its `10X` files
  renamed `TX` to match the engine's card codes; the back is "Card back 01"
  by David Bellot (LGPL, via Wikimedia Commons) from the same classic
  vector-playing-cards lineage — white frame and lattice over a dark-blue
  field (its red recolored to `#1a3a80`, the app's own card-back blue), and
  its 167.08:242.67 viewBox matches the faces', so backs and faces fill the
  same boxes.
  `cardImg()` serves `.svg`, and the fixed-height card boxes were retuned to
  the new ratio: board cards 92 → 90px wide, hole cards 142 → 132px, the tiny-card
  heights up a few px (the old "Bigger hole cards" 142px entry above is
  superseded).
- **Action column (2026-12-12)**: the player's actions left the wrapping row
  for a column one card wide and as tall as the hole cards (132×192; since
  rescaled with the box to 156×228, see "The player box grows" below),
  stacked top to bottom: Check *or* Call, Raise, the slider with its
  "Raise to N" caption above it, the ½/¾/Pot presets, All in, and Fold
  closing the column. The buttons slim to fit (tighter padding; the presets
  run at 0.68rem across equal thirds of the column); renderActions() groups
  the slider and the presets in `.btnRow` rows, and a short stack simply
  drops the middle rows.
- **Flat action buttons (2026-12-12)**: the column's buttons trade the 3D
  casino chrome for the header's plain flat look — pill shape, gradient
  faces, coloured rims, bevels, drop shadows, hover-brighten and press-sink
  all come off, and each button is one flat role colour instead (Fold red,
  Call blue, Check/Sit down green, presets slate, Raise gold, All in dark);
  the disabled state falls to plain half-opacity. `--green-face` and
  `--green-rim` leave `base.css` with their last references. The winner flag
  runs roomier at the same time — wider padding, bigger type, a taller line.
- **Split-pot results name every winner's take (2026-12-12)**: `payouts()`
  records each winner's share alongside the pot's winners (odd chips first,
  in seat order), and `resultText` sums the shares across pots — a shared
  pot now reads "Ann and Bob split 300 chips (Ann: 150, Bob: 150) — Flush"
  instead of one total over "and"-joined names, and a side pot that went to
  a *different* winner — which the many-winners split test had missed, so it
  read "Ann and Bob wins 700 chips" — reads as a split too. The tie machinery
  itself was audited along the way (every 2,598,960 five-card hand against an
  independent reference evaluator, bestRank tie sets fuzzed) and found sound;
  the regression tests pin it: non-adjacent tie sets, kickers breaking equal
  pairs, full-house and quads components, equal straights and flushes
  splitting on the suits-never-break rule, and at the table the three-way
  high-card tie, the odd chip left of the button, the folded man's side pot
  riding along, the tied side pot, and both result texts through the room's
  own path.
- **The player box grows to the buttons it actually has (2026-12-12)**: the
  action column was pinned at the cards' old 192px, but the full stack —
  five 2rem buttons, the slider row with its caption, the gaps — measures
  ≈224px, so rows spilled past the box top and bottom. Cards and column
  both scale to 228px, the card faces with them at the same 167:243 ratio
  (156px wide), and the raise caption pins its line-height so the fit holds
  across font stacks.
- **Stacks-store browser (2026-12-13)**: the backlog's ghost-hunting tool
  shipped. `StackStore` grew `list()` (every settled stack as `{ id, chips }`
  pairs, sorted by id) and `del()` (a real removal dirties the file), and the
  admin protocol grew `adminStacks` / `adminSetStack` / `adminDeleteStack`:
  the list annotates every entry with who holds it — a live entry (seated or
  stood, carrying its name and table) or a ghost (nobody holds it, the
  file's leftover). A set on an id the lobby knows rides `setChips`, so the
  live stack, the log, and the snapshots follow the file; a ghost's set is a
  plain store write, and the same call plants an id with no entry yet. A
  delete takes the entry from memory and from disk — a live player's stack
  returns at the next settle (`persistStacks` rewrites it): the browser is
  the file's window, the roster the table's. The admin page's "Stacks file"
  section lists the entries with their live/ghost status ("at House Table" /
  "stood at …" / "ghost") and per-row Set/Delete, over an add line that
  takes any id; the admin pushes carry `adminStacks` alongside the roster
  and the registry, and the two-second poll re-queries it. The regression
  tests pin the store surface, the protocol's gating + the live/ghost split +
  the file's convergence, and the page's rows; probe15 (the harness in
  `/tmp/opencode/ppshots`) walked the real server through set/delete/add
  and the phone geometry — no overflow at 390/320, the section scrolling
  inside itself like the rest.
- **Connection/session audit (2026-12-13)**: the connect/disconnect/resume/
  session paths were audited end to end — `connection.js`, `handlers.js`,
  `lobby.js`, `stacks.js`, `admin.js`, the client's `state.js`/`actions.js` —
  against a live server (probe scripts kept in `/tmp/opencode/pp-audit`).
  The suite stayed green (162 tests) and the load-bearing guards verified
  sound (the close ordering, chip conservation through a mid-hand grace
  stand, the grace and replaced guards), but the audit found seven open
  bugs: the room-membership leak on table moves, the admin-stand dangling
  session, the ungraced session leak, the buffered-intent reorder on
  reconnect, the doubled failure channel, the stale auto-start countdown,
  and the spectator-flip log line. All seven are documented in the backlog
  section at the bottom of this file.
- **Three audit items shipped (2026-12-13)**: the audit's easiest three —
  C, F, and G, all surgical and server-side. The roomless disconnect now
  deletes the session instead of leaking it: when the `disconnect`
  handler's room lookup misses (the dangling state an admin stand of the
  last seated player produces), the detached session goes with a
  `broadcastTables`, rather than sitting in the registry forever and
  skewing the admin's sessions view. `standUp`'s waiting branch kills the
  auto-start countdown once the count drops below two — `startTimer` and
  `startsAt` nulled — so a lone table stops advertising "auto-starts in
  Xs" from a stale timer. And the join handler captures the session's
  type *before* `sessions.bind` overwrites it, so a seated player
  flipping to spectate logs "joins to watch" instead of "reconnects".
  Each is pinned by a protocol regression test, and all three were checked
  to fail against the unfixed server. A, B, D, and E remain open.
- **The audit's remaining four shipped (2026-12-13)**: A, B, D, and E — the
  backlog's last open items, and the first two of them to touch the client.
  **A**: a table move now leaves the old room (`join` leaves
  `"table:" + oldTable` when the table changes), and the replaced socket is
  pushed out of the *old* session's room rather than the new one's; the
  join handler reordered so the session re-binds to the new table *before*
  the old room's `standUp`, keeping the mover out of `Lobby.remove`'s new
  sweep. **B**: `Lobby.remove` sweeps the vanished room's sessions — each
  deleted, each connected socket pushed `{ code: "table-gone" }` — and the
  client steps that window back to the lobby (`applyError`'s new branch:
  the log says the table closed, the snapshot clears, the name stays, the
  dead table's stored name goes). The admin stand's stood entry goes only
  while the room lives, and `closeTable`'s sweep rides the remove, so a
  closed table's spectators get the push too. **D**: the client gates its
  intents on `STATE.socketConnected` — down, an intent waits in a queue
  instead of riding socket.io's buffer (which flushes *before* `"connect"`,
  into a session still bound to the dead socket id); the queue replays
  behind a successful resume `join` and drops on a refused one. **E**: the
  ack is an acked failure's only channel — both `fail()`s answer the ack
  alone, the `"error"` event stays for the un-acked pushes (`replaced`,
  `table-gone`), and the admin page's dead error listener went. Each fix is
  pinned by a regression test (the move test's chat check, the sweep test's
  registry + pushes + re-seat, the queue-and-replay pair, the authorization
  test's single channel), the C test's dangling state now grown directly
  (the lobby's own paths sweep it real), and each was checked to fail
  against the unfixed code. 168 tests, lint clean.
- **The disconnected-seat start gate (2026-12-13)**: a hand no longer deals
  to a disconnected seat — the bug the live run reported: the table
  auto-started (and the dealer's and admin's starts sailed through) with the
  other player held by the grace, the game running with one live player
  against a seat the turn timer played for them. `TableRoom` grew the start
  gate itself — `canStart()`: waiting, two seats, every socket live — and
  `beginHand`, `scheduleStart`, the dealer's `start`, and the admin's
  `startTable` all funnel through it; `startRefusal()` names the gate's
  reason, so the refusals read "the hand waits for Bob to reconnect"
  (`disconnected`) instead of a misleading "too-few" against two seated
  players. The disconnect handler cancels an armed countdown the moment the
  seat goes down (`cancelStart`, extracted from `standUp`'s waiting branch —
  the F fix's code), and the reconnect re-arms it through the join's own
  `scheduleStart`. The waiting table's hint names the away seat ("Waiting
  for Bob to reconnect…", render.js's mirrored `listJoin`). Pinned by the
  protocol test (the countdown dies with the disconnect, nothing deals past
  the old firing time, the dealer's and the admin's starts refuse by name,
  the reconnect re-arms and the hand starts), a room-level gate test, and
  the client test's hint case; the protocol test was checked to fail against
  the unfixed server. The room tests seat their dealers through a `seat()`
  helper — an unbound player reads as disconnected and holds the start.
  170 tests, lint clean.
- **The seat-vs-connection audit's three (2026-12-13)**: the audit re-walked
  the start-gate class — *counting seats, never connections* — across every
  path that touches connected state, the timers, and room membership, and
  probed each finding against the live server (probes kept at
  /tmp/opencode/pp-audit2). Three shipped, each pinned by a test checked to
  fail against the unfixed code. **The disconnect handler's `cancelStart` ran
  for any session bound to the room**: its own comment says "the moment the
  *seat* goes down," but a spectator's or a stood socket's drop holds no seat
  for the gate to wait on — and nothing but a join, a stand, or the next hand
  re-arms `scheduleStart`, so with both seats live and the countdown armed, a
  watcher closing their tab froze a startable table on "waiting" forever. The
  cancel is gated on `room.seatOf(s.id) >= 0`; the grace timer stays broad on
  purpose — it is what deletes a disconnected spectator's session on lapse.
  **`Lobby.remove` pushed `table-gone` but never evicted the swept socket
  from the dead room**: the moved-socket fix's (A) own residue, for the room
  that goes away entirely — a room of the same name grown later pushed its
  join lines into the ghost's log. The sweep now leaves each socket out of
  the room with its session. **The client mirrored the start gate halfway**:
  the dealer's branch showed "Start hand" at `players.length >= 2` even with
  an away seat — the very count the server refuses by name — while the
  non-dealer branch got the "Waiting for Bob to reconnect…" hint. The
  dealer's Start now waits with the seat, hint and all. Also noted, unfixed:
  `nextHand`'s unguarded `this.lobby.remove` (`beginHand` guards; reachable
  only roomless, i.e. from a test harness), `standUp`'s unreachable final
  `else` (showdown rides the `!inHand` branch), the full-table gate counting
  grace-held seats (arguable by design — the seats own stacks), and seat
  swaps with an away seat (harmless between hands). Gotcha 14 carries the
  countdown's owner rule. 171 tests, lint clean.
- **The showdown's muck/show choice (2026-12-13)**: after a hand a live
  player may hide it from the reveal or put it back. Any non-folded player
  at a *real* showdown (not an uncontested win — there is no reveal to
  muck) gets the choice for the whole result phase: the new `muck` intent
  (`{ muck: true|false }`, toggleable until `beginHand` clears the room's
  `mucked` set) logs "Ann mucks" / "Ann shows" and re-syncs. The server
  gates it in the snapshot — `you.muckable`, and `players[].mucked` riding
  the reveal — and withholds a mucked hand from everyone but its owner
  (`you.hand` keeps it for the mucker); refusals reuse `no-hand` (wrong
  phase) and `rejected` (no live hand). The client swaps the action column
  for a single Muck (dark, All in's face) / Show (green, Check's) button
  off `you.muckable` alone, the status line stands down for it, and the
  mucker's seat box flags "mucked" in its status. Pinned by a lobby room
  test (the choice, the refusals, the reset with the next hand — and the
  fold test's uncontested win now pins the shut choice), a protocol test
  (the intent over real sockets, both views, the log lines, the payload
  validation), and a client test (the button, its intents, the seat flag,
  the plain hint without the flag). 176 tests, lint clean.
- **Your box leads the quadrant (2026-12-13)**: the seat quadrant draws the
  player's own info box first, whatever the seat order — `renderSeats`
  lifts `STATE.playerId`'s player to the front of the display order, and
  the snapshot's seat index rides with the player unchanged (the dealer
  flag, the blind pills, and the swap target all key off the seat, not
  the box's place). A spectator holds no seat, and the order stands as
  the snapshot has it. The fewest-moves insert keeps its rule — rows in
  their slot are untouched. The seat test pins the pin (a Bo-first
  snapshot still yields to your box, the dealer flag holding its seat),
  and the no-re-appended test's reorder case now moves through the other
  seats.
- **Your boxes stand out (2026-12-13)**: the places that are yours read as
  one — the quadrant's `.seat.you` box and the `#playerBox` (hole cards &
  actions) both wear a bolder accent edge (the `--accent` skyblue rim,
  ringed one pixel out with a `0 0 0 1px` shadow over the card shadow)
  and a whisper of the same wash over the dark card face, a flat
  `linear-gradient(var(--you-wash), …)` background-image that layers over
  `--card-face` rather than replacing it. `--you-wash` (the accent at
  0.12) joins the design tokens in `base.css`. The states compose: the
  turn seat's wash and outline ride on top, and the winner's green edge
  (later in the file) still takes the winner's box; the phone and
  landscape queries touch neither the edges nor the backgrounds, so the
  treatment carries through every breakpoint. `#player` shows seated-only,
  so the box's treatment never meets a spectator. Probed against the
  live server (two browsers, both views): your box and the player box
  carry the skyblue edge and wash, the other seat stays plain, no
  overflow at 1280 or 390.
- **The hello-and-reload (2026-12-13)**: an open tab wears the build its
  page loaded with — a server restart's CSS/JS changes never reached it.
  The server now stamps a version per boot (the package's plus
  `Date.now() "." boots`, so two boots in one millisecond still differ)
  and pushes `hello { version }` on every (re)connection. The client's
  `applyHello` (state.js) records the page's first hello and flags a
  later one that disagrees; `actions.js` answers the flag with
  `location.reload()` — the stored identity resumes the seat on the fresh
  page's reconnect, so a mid-hand restart costs the tab nothing but the
  reload. The admin page rides the same rule inline (its sessionStorage
  password re-signs the fresh socket). The decision is the pure half in
  state.js so the client test can pin it (first hello records, same rides
  along, new reloads, fresh page records); the protocol test pins the
  wire (the hello on connect, the shape, two boots never sharing a
  version). `location` joins the client's eslint globals. Probed against
  the live server (probe kept at /tmp/opencode/ppyou): a restart under an
  open tab reloads it, the reloaded page reloads again on the next
  restart, and a quiet server leaves the page alone. README: the hello
  row. 178 tests, lint clean.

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
   now walks to the next `ableAt` seat. The preflop lead is the seat after
   the big blind (`Table.bigIdx`, set by `blinds()` every hand — with
   sitters-out between the blinds and the button, the walk carries it the
   rest of the way; a hand with no blinds posted keeps the old nominal),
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
   in `sessionStorage`. The stored `tableName` can go stale too — a page
   closed onto a table since deleted resumes onto a name the registry does
   not know — so the join handler resolves against the registry and falls
   back to the home table: a join never births a room.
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
10. ~~**The admin stand pushes its stood entry *after* `standUp`**~~ — dead
    with the stood bench (2026-12-13): `Lobby.stand`, the per-room stood
    entry, and the snapshot's `stood` view are all gone. `endSession` stands
    up with no entry to follow, and the protocol test waits on the ender's
    seatless view instead.
11. **The seat quadrant is a body-level section, not the felt's**: the ring
    era's absolute `#playerList` footprint is long gone, and with it the
    two-homes reparent — the list is a three-column grid section between
    `#player` and `#footer` in the HTML, one home on every layout. Don't
    reintroduce `matchMedia` moving it, and don't parent it back under
    `#main`. Two hooks live outside the CSS: `renderSeats` toggles the
    section's `hidden` while there is no snapshot (the HTML ships it
    hidden), and `.seat` carries `position: relative` — the winner's
    floating title anchors to its box only through that (the phone query
    folds the title to a static banner, which wants no anchor).
12. **`appendChild` of a connected node restarts its CSS animation**: the
    ring's order pass used to re-append every seat row on every render, so
    any unrelated `notify()` — the peek toggle from clicking the big cards,
    a log line, any socket event — replayed the `.fade-in-image` animation
    and flickered the seats' small cards. `renderSeats` now inserts a row
    only when its slot is wrong (`insertBefore` at the index); rows in
    place are untouched. Keep it that way: "just appendChild to keep the
    order" looks equivalent and isn't.
13. **`pot.shares` is index-aligned with `pot.winners`**: `payouts()` pushes
    one share per winner (odd chips first, in seat order), and `resultText`
    sums `shares[i]` into `winners[i]`'s total across pots to spell the
    split. Reorder either list in `payouts()` and the result text silently
    misattributes who took what — the room-path result-text tests are the
    only thing that would catch it.
14. **The auto-start countdown belongs to the seat, not the room**: the
    disconnect handler cancels it only when the dropping session holds a live
    seat (`getPlayer(s.id)` and not sitting out) — a spectator's or a
    sitter's drop moves nothing the start gate waits on (the
    sitter's own `setAway` re-arms the countdown through its own
    cancel-then-schedule), and the only re-arms of `scheduleStart` are a
    join, a stand, a sit-out toggle, and the next hand, so a seatless cancel
    would freeze a startable table on "waiting" forever. (The grace timer
    beside it stays broad on purpose: it is what deletes a disconnected
    spectator's session on lapse.) Symmetrically, `Lobby.remove` evicts each
    swept socket out of the dead room with its session — stay-subscribed, a
    ghost collects a re-created table's log lines under the same name. Don't
    "simplify" either gate away.
15. **The folds hang on the DOM, and the `:has` traps are spent**: the
     action area's fold used to hang on `#playerButtons:has(.btnRaise)`
     and the header's on `#header:has(#playerInput[hidden])` — both hooks
     are gone: the action area's two columns are the render's own
     `actCol`/`raiseBox` pair (the landscape caption undo now beats the
     phone's plain `#playerButtons .sliderRow` rule on source order
     alone), and the header lost its inputs entirely (the lamp, the
     table, the links — a long table name ellipsizes). What survives of
     the old lesson: `:has()` counts its argument's specificity, so a
     `:has` hook outranks a plain rule that would otherwise beat it on
     source order — weigh one carefully if it ever comes back. The
     header's rows keep their ellipsis treatment for the old reason:
     without `min-width: 0` a flex row's automatic minimum is its text's
     full width and a long table name shoves the header past the viewport
     instead of ellipsizing. The log's `100dvh − 590px` is the compressed
     stack's measured budget, not a round number — retune it with the
     probe when the stack above the log changes shape.
16. **`state.js` and `actions.js` import each other, on purpose**: the
     offline intent queue lives in `actions.js`, but the seat's departures
     (`clearSeat`, the `replaced` and `table-gone` pushes) live in
     `state.js` — and `clearPending` rides an import to reach them. The
     cycle resolves only because both sides call each other's bindings
     from inside functions, never at module evaluation; a top-level call
     across the pair breaks the boot with a `let`/`const` TDZ error. If
     the queue ever outgrows `actions.js`, move it to its own module
     rather than leaning harder on the cycle.
17. **A detached `node --test` child can spin forever, and `timeout`
     does not always catch it**: the default isolation runs each test
     file as a child of the runner, so `timeout`/`timeout -s KILL` kills
     the runner and orphans the spinning child, which keeps allocating
     — the grace-capture differential check against the unfixed source
     spun at ~150% CPU with unbounded RSS (37GB, then past 120GB, three
     machine-wide OOM kills and the opencode daemon with them; on one
     restart loop every resumed session re-ran the check and re-OOMed
     the box within minutes). When a targeted check misbehaves, check
     `pgrep -f "node --test"` for orphans afterwards and kill by pid —
     and prefer `--test-isolation=none` for differential runs so the
     timeout wraps the test itself.

## Next-time candidates

- ~~**Mobile polish backlog**~~ — done (2026-12-12): all nine items from
  the phone audit shipped — the two overflow zoom-outs, the form-control
  font, the tap targets, the phone player box, the landscape compression,
  the phone header, the admin page's zoom-out, and the viewport small
  print (below).
- **Replays / hand history**: the seeded RNG is the deterministic foundation,
  but nothing server-side uses it yet — rooms always
  deal from the crypto default, and there's no way to record or replay a
  hand. `Table { seed }` + a per-room seed would unlock it.
- ~~**Escalating blinds**~~ — done (2026-12-13): the per-table levels
  schedule with its rounds/minutes trigger shipped — `Table { levels,
  escalation }` + `setLevel`, the room's `beginHand` picking the level, and
  the admin's create line carrying the config. See the entry above.
- ~~**Cross-tab identity (the big one)**~~ — done (2026-12-12): the identity
  moved from `sessionStorage` to `localStorage`, so persisted stacks work
  across tabs, windows, and restarts. The admin page's `adminPassword`
  stays in `sessionStorage` on purpose; the per-browser flip side is
  gotcha 7.
- ~~**Stacks-store browser**~~ — done (2026-12-13): the "Stacks file" panel
  on /admin — every persisted stack, ghosts included, with per-row
  set/delete and an add line for any id. `StackStore` grew `list()` and
  `del()`; the protocol grew `adminStacks`/`adminSetStack`/`adminDeleteStack`
  (a live id's write rides `setChips` so the felt follows). See the entry
  above.
- **Ban list**: a persisted list of banned players checked in the `join`
  handler and managed from /admin. The key needs deciding — playerId
  survives a rename, names are what the engine's eviction paths use, and a
  determined player controls neither. Persistence belongs beside
  stacks.json (a second JSON file, same shape of store). (The kick —
  `adminKick` — ships as the immediate counterpart: it clears the seat
  now, the rejoin stays open; the ban would be the standing refusal.)
- ~~**A password for an existing table**~~ — moot (2026-12-13): the join
  gap closed first. A join never opens a table anymore — an unknown name
  falls back to the home table — so every table is born from the admin's
  create line, password and all, and the home table (the one table the
  delete-and-recreate could never reach) can carry its lock at boot via
  `start({ options: { password } })` should it ever be wanted. See the
  entry above.
- ~~**Connection/session audit backlog**~~ — done (2026-12-13): all seven
  items from the audit of the connect/disconnect/resume paths (section at
  the bottom) shipped — C, F, and G first (the three easiest), then A, B, D,
  and E: the room-membership leak, the admin-stand dangling session, the
  buffered-intent reorder, and the doubled failure channel.
- ~~**Network-race audit backlog**~~ — done (2026-12-13): all six items
  the audit left open shipped — the ack timeout, the join's
  seating-failure cleanup, the feed's dedupe gone, the sessions' reverse
  index, the dead `startIdx` repair struck, and the grace timer's room
  capture. The three real races had shipped ahead of it. See the section
  at the bottom.
- ~~**adminLogin rate limiting**~~ — done (2026-12-12): wrong passwords
  count per handshake address; `maxFails` (default 5) locks the address out
  for `lockMs` (default 30s), doubling with every failed round. The `locked`
  ack spells out the seconds left; `start({ adminThrottle })` overrides.
- Housekeeping: `package.json` version bumped to 1.0.0 (all refactoring phases
  and UI overhaul Phases 1a–4a shipped). The favicon is now a real chip icon
  (`images/favicon.ico`, linked from both pages); `serve-favicon` stays for
  the bare `/favicon.ico` requests browsers make.
- **UI overhaul Phase 5**: ~~polish and responsiveness~~ — done, absorbed
  into the UI cleanup backlog below (the audit of 2026-12-12 turned it into
  the concrete items, and all shipped).
- ~~**Outdated packages**~~ — done: eslint 10 (flat config) and express 5
  are in `package.json`, tests and lint green. Watch express 5's API
  changes (path-to-regexp v8: `*` routes need a name, e.g. `/*splat`) if
  new routes are ever added.
- ~~**Mobile compact-table rework**~~ — done (2026-12-13): all six items
  shipped — the hole cards hold the phone's left with the compact player
  list (the seat boxes, reparented) to their right, the felt is a band
  barely taller than the board cards, the interface rides up until the fold
  lands in the log at every portrait size, and the probe sweep verifies the
  lot (landscape and desktop stay). The concrete items are the section at
  the bottom of this file.
- ~~**The permanent home table**~~ — done (2026-12-13): the default table
  ("House Table") is born with the lobby and rides out every removal — the
  registry is never empty, the admin's close and delete refuse it, and the
  emptied home room stays on offer for the next joiner. The concrete steps
  are the section at the bottom of this file.

### ~~Mobile backlog (from the 2026-12-12 phone audit)~~ — all nine shipped (2026-12-12)

Audited with playwright-core at 390×844 (iPhone 14/15/16-class), 360×800
(common Android), 320×568 (SE-class) and 844×390 landscape — screenshots
and geometry probes from `/tmp/opencode/ppshots` (`mobile.js`,
`probe2.js`–`probe14.js`, run against the server on :8442; each size joins
its own table so the seats don't collide, and both players leave at the
end of each size — a re-run inside the 120-second seat grace (`graceMs`)
otherwise collides by name, and a restarted server is the clean slate). The headline: the phone layout
is desktop-shrunk, and **one wide element zooms the whole app out** — a
content row wider than the viewport widens the layout viewport itself
(measured: 497px mid-hand, 544px in the lobby, on a 390px screen), so
everything renders small and the page pans sideways. Items, roughly in
priority order:

- ~~**M1. The lobby row overflows the viewport (544px)**~~ — done
  (2026-12-12): below 600px the `.lobbyTable` wraps (`flex-wrap: wrap`, a
  tighter row gap), the fields shed their min-widths, and the name takes
  the seat's nowrap-ellipsis treatment. Verified at 320/360/390: the
  lobby's layout viewport is the screen's own width (the Join button's
  edge lands inside it at 310–380), the rows read as two clean lines, and
  even a 32-character table name fits at 320 without clipping.
- ~~**M2. The hole cards + action column overflow mid-hand (497px)**~~ —
  done (2026-12-12): below 600px the hole cards cap at `min(156px, 26vw)`
  and the second card overlaps the first by 48px, poker-hand fashion.
  Verified at 390/360/320: the cards column measures 160/144/123px, the
  box's two children sit inside the viewport (the box itself 343/328/307),
  and the mid-hand layout viewport is the screen's own width again (it was
  497 — the whole app zoomed out). At ≥601px nothing changes: the cards
  keep their full 156px and their gap.
- ~~**M3. Buttons and inputs render Arial 13.3px**~~ — done (2026-12-12):
  `base.css`'s `input` and `button` rules carry `font: inherit`, so both
  take the app's monospace 16px instead of the UA default — the whole app
  wears one face now, and the inputs' 16px stops iOS Safari zooming the
  page in on focus. Verified at 1280 and 390: every action button still
  measures 32px tall (the `min-height` governs, the 228px column fit and
  its zero spill untouched), the desktop geometry is unchanged, and the
  headers' bold weights survive (their rules postdate the shorthand).
- ~~**M4. Tap targets sit under the 44px guideline.**~~ — done
  (2026-12-12): the phone query lifts every button to a 2.75rem minimum
  (the header's, the lobby's, and the seat swap's smaller minimums carry
  their own overrides; the swap also goes 44px wide), the raise slider
  becomes a 2.75rem row around a real track and a 1.6rem round thumb
  instead of the UA's 29px strip, and the presets' 0.68rem micro-type
  grows to 0.85rem now that they run full-width thirds. Verified at
  390/360/320, mid-hand and between hands: no visible button under 44px
  (actions 184×44, presets 122×44, "Say" 45×44, header 128×44, seat swap
  44×44), and the desktop's 32px buttons and UA slider are untouched.
- ~~**M5. The player box wants a real phone layout.**~~ — done
  (2026-12-12): below 600px the box turns column and takes the viewport's
  full width (`flex: 1` — the `.row` packs its items to the left
  otherwise): the overlapped cards centre on top and the actions become a
  full-width two-column grid beneath — Call | Raise, the slider row and
  the preset thirds spanning both columns, All in | Fold — at auto
  height, the 228px column's fit arithmetic relaxed. Sit down and the
  chips note span a full row. Verified at 390/360/320: the box measures
  the viewport's width, the grid columns 184/149px, no overflow, and
  ≥601px keeps the side-by-side column.
- ~~**M6. Landscape parks the player box below the fold.**~~ — done
  (2026-12-12): the landscape query (landscape orientation at ≤550px of
  height) compresses the whole stack — the felt's padding to 1rem/6rem,
  the board row to 3.8rem, the dealer's empty 3rem row to 2.2rem, tighter
  seats, the box's cards shrunk to 100px with the actions in a wrapping
  row beside them, the log down to a 3rem peek, the header's buttons to
  2rem. It trails the 600px query, so a 640×360-class phone gets it too
  and its column box and button grid are undone back to side-by-side.
  Verified at 844×390, 667×375 and 640×360 mid-hand (probe10): the box
  sits wholly inside the viewport unscrolled (bottoms 336/355/355 — at
  the audit size the chat row is on screen too, and the fold lands in
  the log, never above it), no overflow, nothing under 32px (the seat
  swap's 28×23 goes 32×32), and portrait and desktop are untouched.
- ~~**M7. The header eats 126–153px on phones**~~ — done (2026-12-12):
  below 600px the label column narrows to its text (3.7rem), the input
  rows lose their vertical margins, and the identity spans ellipsize
  instead of wrapping a second line. The info column keeps a 12rem basis
  with `min-width: 0` so the buttons and links fold onto the line below
  it rather than sharing the row and squeezing the fields to a slit —
  and the wrap rule moves to the direct-child combinator, because the
  inner rows inside `#info` must stay nowrap or a shrunk field wraps
  under its label instead of shrinking. Verified at 390/360/320, lobby
  and seated (probe11): the header measures 134–161px in the lobby and
  177px seated before, 126px and 102–126px now, no horizontal overflow
  anywhere, and the desktop's 82/52 is untouched.
- ~~**M8. The admin page zooms out to ≈600px.**~~ — done (2026-12-12):
  below 600px the gate's row wraps (the password field takes the width
  it's owed, `#gateMsg` a line of its own — its overlap had also made
  Sign in untappable by pointer), the toolbar wraps (the 22rem broadcast
  input a full row, the buttons below), and each section becomes a
  horizontal scroll container, so the roster's ≈400px min-content table
  (wider with rows) scrolls inside its section instead of widening the
  layout viewport. Verified at 390/360/320, gate and signed in
  (probe12): the layout viewport is the screen's own width everywhere,
  Sign in taps with a real pointer click at every size, the roster
  section scrolls, and the desktop is untouched — the 60rem tables fit
  without scrolling and the gate and toolbar keep their geometry.
- ~~**M9. Small viewport polish**~~ — done (2026-12-12): the body's
  `min-height` takes `100dvh` behind a `100vh` fallback — iOS Safari's
  dynamic toolbars make `100vh` the stowed-away viewport, so the footer
  could end a swipe underneath it. Both pages' viewport metas take
  `viewport-fit=cover`, and the client's header and footer and the
  admin's header and body bottom carry `env(safe-area-inset-*)` padding
  (`calc()` adds the top and bottom insets, `max()` keeps the base
  padding off the notched sides; the landscape header's shorthand grew
  its own longhands so it stops squashing them). The felt's
  `border-radius: 50%` flattens to `50% / 4rem` below 600px — at phone
  proportions it read as a tall ellipse; the landscape and desktop felts
  keep the full ellipse. Verified (probe14): dvh computes to the live
  viewport's height, the phone felt measures 50%/64px while landscape and
  desktop keep 50%, and the env paddings resolve to their base values
  un-notched; the probe9 re-run is identical, the full mobile sweep sits
  at overflowX=0, and the admin re-run is unchanged.

### ~~UI cleanup backlog (from the 2026-12-12 audit)~~ — all fourteen shipped (2026-12-12)

- **A. Code organization** — the action buttons carry role classes
  (`btnFold`/`btnCall`/`btnCheck`/`btnPreset`/`btnRaise`/`btnAllin`/
  `sitDown`, plus `rosterChips`/`rosterBet`/`sessionHeld` on the admin's
  colour cells): every `nth-child` and `:has()` positional rule is gone, and
  the Check-vs-Call guesswork with it. `css/base.css` (linked first from
  both pages) carries the shared shell — body/input/button, `[hidden]` — and
  the design tokens (`--chip-green`, `--wager-gold`, `--accent`,
  `--status-grey`, `--felt`, the gold plate and green faces, the
  `--card-*` dark-card language). `client.css` is re-sectioned functionally
  (shell · header · lobby · felt & cards · seat ring · player box & actions ·
  log & chat · responsive), and the dead declarations went (the doubled
  card-row height, `label`'s float-era `float: left`).
- **B. Layout robustness** — the seat ring is the felt's own footprint:
  `#playerList` sits absolutely inside `#main` (see gotcha 11) instead of
  guessing the felt's height with the `min-height: 17rem` / `margin-top:
  -17.2rem` pair, and its transparent body passes clicks through — the
  dealer's Start button, which the ring used to cover, is clickable again.
  Card backs carry a `cardBack` class from `cardImg()`; the
  `img[src$="b1fv.png"]` filename coupling is gone.
- **C. Visual consistency** — `#playerBox` joined the seats' dark-card
  look (`--card-face`/`--card-edge`/`--card-shadow`) instead of the flat
  `#999999`; `#messages` scrolls (`overflow-y: auto`, newest on top) instead
  of silently clipping; the lobby Join and the seat `⇄` swap share a
  `.btnQuiet` utility tier under the poker buttons.
- **D. Responsive & accessibility** — `:focus-visible` rings on the action
  buttons and the `.btnQuiet`s; `prefers-reduced-motion: reduce` silences
  the card fade; the countdowns are `role="timer"` with real `aria-label`s
  ("Time left to act", "Time until the hand starts"); and below 600px the
  ring drops out of the absolute scheme into a vertical seat list — the
  header row wraps too, which is what was actually pushing past the
  viewport on a phone (nothing overflows at 390px now, nine seats included).

Verification harness (kept outside the repo, in `/tmp/opencode/ppshots`):
playwright-core driving the system chromium — fixed screenshots, a geometry
probe (rects + computed styles of every key element on both pages), and
canvas pixel-diffs. A1–A5 and B8 came back pixel-identical to the baseline;
B6, C, and D were checked against the probe instead (seat rim positions,
viewport overflow, the nine-seat ring at 1280/800/390px).

### ~~Connection/session audit backlog (from the 2026-12-13 audit)~~ — all seven shipped (2026-12-13)

The connect/disconnect/resume/session paths — `server/connection.js`,
`handlers.js`, `lobby.js`, `stacks.js`, `admin.js`, the client's
`state.js`/`actions.js` — audited against a live server: every item below
was reproduced with a probe against a booted server (the scripts live in
`/tmp/opencode/pp-audit`; symlink the repo's `node_modules` into the probe
dir, or `/tmp/opencode/node_modules`' stale socket.io-client shadows it).
Seven items, severity order, all confirmed; C, F, and G (the three easiest)
shipped 2026-12-13, and the remaining four shipped the same day.

- ~~**A. Table moves leak the old room's socket.io membership**~~ — done
  (2026-12-13): `join` leaves `"table:" + oldTable` when the move changes
  the table, so a moved socket stops receiving the old room's `event` lines,
  and the replaced socket is pushed out of the *old* session's room — not
  the new one's, where it was never a member. The join handler reordered
  around it: the session re-binds to the new table *before* the old room's
  `standUp` runs, because the move can take the old room with it (the last
  player leaving) and `Lobby.remove`'s sweep (B) must not drag the mover
  out mid-move. The move test pins it the audit's way: Ann moves T1→T2, and
  Bob's T1 chat no longer lands in Ann's log (the old table still hears
  itself).
- ~~**B. Admin stand of the last seated player leaves a dangling session and
  a frozen view**~~ — done (2026-12-13): `Lobby.remove` now sweeps the room
  on its way out — every session bound to it is deleted, and a connected
  socket is pushed `{ code: "table-gone" }`. The client's `applyError`
  steps that window back to the lobby the way `clearTable` does: the log
  says the table closed, the frozen snapshot clears, the name stays, and the
  dead table's stored name goes with it. The stand's stood entry is pushed
  only while the room lives — an orphaned room's entry was invisible to the
  roster and the sit-down view anyway — and `closeTable`'s own session sweep
  rides the remove now, so a closed table's spectators get the push too. The
  join reorder above is what makes the sweep safe for movers; the cash-out
  stack rides the store, so the stood player rejoins from the lobby on it.
  The protocol test grows the real state (a seated player plus a spectator,
  then the admin stand of the last seat) and pins the swept registry, the
  table-gone pushes, and the re-seat.
- ~~**C. A disconnect with no room leaks the session forever**~~ — done
  (2026-12-13): the roomless disconnect deletes the session (and
  `broadcastTables`es, the leave path's convention) instead of returning —
  with the room gone there is no seat to grace, and the detached session
  would sit in the registry forever, `connected: false`, skewing the admin
  sessions view. Hardened regardless of B, as the audit prescribed. The
  protocol test grows the dangling state the real way — an admin stand of
  the last seated player, whose connected session survives the stand bound
  to the dead table — then disconnects and pins both the registry's cleanup
  and the admin sessions view's. (The original repro still holds: after
  `adminStand`, the lobby lists no rooms while the session survives with
  its old `tableName` — until it disconnects, which is now the cleanup's
  trigger.)
- ~~**D. Intents buffered during an outage arrive before the resume join**~~ —
  done (2026-12-13): the client gates its intents on `STATE.socketConnected`
  instead of riding socket.io's own buffer — an intent made while the socket
  is down waits in a queue (`client/actions.js`), and the queue replays once
  the resume `join` has re-bound the session to the live socket; a refused
  resume drops it (its intents would fail `not-seated` all the same). The
  reorder socket.io-client does internally (`emitBuffered()` ahead of the
  `"connect"` event) never sees them. The client test pins both paths:
  down → the intent waits, reconnect → `[ listTables, join, chat ]` in
  order; refused resume → the buffer drops.
- ~~**E. Every handler failure reaches the client twice**~~ — done
  (2026-12-13): the ack is the failure's only channel — `fail()` in
  `handlers.js` and `admin.js` answers the ack and emits nothing, and the
  `"error"` event stays reserved for the un-acked pushes (`replaced`,
  `table-gone`). The client already logged ack failures in `intent()`, and
  the admin page's `report()` does the same, so the page's now-dead
  `socket.on("error")` listener went with it. The authorization test pins
  the single channel: the out-of-turn failure answers its ack and leaves no
  error event behind.
- ~~**F. Stale auto-start countdown when the table drops below two
  players**~~ — done (2026-12-13): `standUp`'s waiting branch nulls
  `startsAt` and clears `startTimer` once the count drops below two, so
  the lone table stops advertising "auto-starts in Xs" the moment the
  second player leaves. Verified: the stand's own sync carries
  `startsAt: null`, and past the old timer's firing time the table is
  still waiting with no countdown — nothing re-arms.
- ~~**G. The player→spectator flip logs "reconnects"**~~ — done
  (2026-12-13): the join handler captures the session's old type into
  `wasSpectator` *before* `sessions.bind` overwrites it, and the join
  log's ternary reads that — a seated player flipping to spectate logs
  "joins to watch" again, and a spectator resume still reads "reconnects".
  Verified both ways by the protocol test.

Verified sound along the way — don't re-audit from scratch: `close()`'s
ordering (socket.io's `io.close()` fires every socket's `_onclose`
synchronously, ahead of `Lobby.halt()` and `Sessions.clearGrace()`, so no
grace or room timer survives the close — gotcha 9 holds; the probes saw no
re-armed grace and no post-close stacks write); chip conservation through a
mid-hand grace stand (the leaver is spliced out before payouts can pay
them, and `standUp`'s pre-evaluation persist is the correct cash-out — the
probe's stacks file read 1025 + 975 = 2000); the grace timer's
`if(s.socketId) return` guard, the replaced-socket disconnect no-op, and
the delete-before-`standUp` ordering on the leave and grace paths.

Hardening-only notes: `bind` doesn't sweep other sessions pointing at the
same socketId (`bySocket` returns the first match, so a second session on
one socket would read `connected` forever — unreachable from the shipped
client); a stood player whose entry ages out of the `STOOD_KEEP` cap renders
as "spectating" (`stoodView` null); Sit-down at a full table fails
`table-full` where the lobby's Join button is pre-disabled.

### ~~Mobile compact-table backlog (2026-12-13)~~ — all six shipped (2026-12-13)

The phone stack today runs header → felt (band + the seat list under the
board) → columned player box → 25vh log, and mid-hand the fold lands
between the controls and the table. The rework: the hole cards move to
the left edge, the seat boxes come off the felt and become a compact
player list to the cards' right, the felt shrinks to a band only slightly
taller than the board cards, and the rest of the interface rides up so a
portrait phone sees most of the table without scrolling. Desktop (≥601px)
and the landscape query keep their current shapes unless an item says
otherwise. Items, in dependency order:

- ~~**A. Reparent the seat list into the player box.**~~ — done
  (2026-12-13): the matchMedia reparent (candidate ii) — `placeSeatList` in
  `initDom` moves `#playerList` into `#playerBox` between the cards and the
  buttons on the phone side of the 600px line, and back into `#main` on the
  other, listening for the line's change; the HTML never moves, so the
  desktop ring keeps its `#main` anchor untouched. Below 600px the box is one
  wrapped row (`flex-direction: row; flex-wrap: wrap`): the overlapped cards
  hold the left, the list (`flex: 1 1 8rem`) takes the space to their right,
  and the action grid — `width: 100%` — wraps beneath. The client test pins
  both directions (the harness grew a driveable `matchMedia` stub: jsdom
  ships none); the probe confirms the desktop ring's home, inset, and the
  box's two-children shape at 1280 and 844×390, unchanged.
- ~~**B. The compact list rows carry the seat boxes' every field.**~~ —
  done (2026-12-13): the rows keep `buildSeat()`'s markup — every field
  (name + "(you)", dealer disc, SB/BB pills, chips, wager, total, cards,
  status/countdown, winner, swap) — and the phone query folds the three
  stacked lines into two: `.seat` turns row-and-wrap, `.seatHead` grows on
  the first line beside `.seatMoney` (the name ellipsizes as the money
  grows), `.seatFoot` takes the second full-width with the swap pushed to
  its right edge, and the Winner banner (`flex: 1 1 100%`) claims a line of
  its own above. The list is a flex column capped at `10rem` — the cards'
  height — scrolling inside itself at a full nine, its `pointer-events`
  back on so the scroll is grabbable; the rows' type drops to 0.8rem and
  their card backs to 20×29. Measured at 390: rows 59–60px across two
  lines between and mid-hand (the winner's 102px with its banner; three
  lines only at 320 when a wide bet string forces the money down).
  `renderSeats`' slot-insert and the seat order are untouched.
- ~~**C. The felt shrinks to a band of board cards.**~~ — done
  (2026-12-13): below 600px `#main`'s padding collapses to `0.6rem 1rem`
  and the flattened radius follows to `50% / 2.5rem`. `#gameCards` sizes
  to its cards (`height: auto`) but reserves the river row's height
  (`min-height: min(131px, 24.7vw)` — `min(90px, 17vw)` at the 167:243
  ratio) and takes the band's full width, cards centred inside — the band
  measures the same preflop, mid-hand, and at the river (147px at 390
  against 96px of cards), so the streets landing never shift the controls
  below. The dealer's reserved 3rem goes (`min-height: 0` — the row
  collapses when the hand empties it) and the pot plaque leaves its
  absolute corner for a static, centred line of its own under the board
  (`#table` wraps). The landscape query trails and undoes what it must:
  the felt's roomier `50% / 4rem` corners, the pot back absolute, the row
  unwrapped, and the river reserve zeroed (a `min-height` beats a
  `height`, and the short felt would otherwise carry a river's empty
  room) — 568×320's band measures 131px again.
- ~~**D. The rest of the interface rides up.**~~ — done (2026-12-13): the
  section margins halve (`#main`/`#player`/`#footer` to 0.25rem), the band's
  padding tightens to 0.3rem and the pot plaque a step down, and the header
  compacts twice over — 0.2rem padding with the wrapped-row gap at 0.25rem,
  and seated (the `#header:has(#playerInput[hidden])` hook is the seated
  state itself) the name and table spans fold onto one line, the rows
  carrying `min-width: 0` so the table's ellipsizes as it must. The raise
  grid folds from four rows to three under its own `:has(.btnRaise)` hook:
  Check/Call, Raise and All in share the first row; the slider spans the
  second's left two columns with its caption riding beside the track (the
  landscape query matches the `:has` specificity to undo it back above);
  Fold takes the second's right cell; the presets close the third. Without
  a Raise button the two-column auto-placement stands. The grid's buttons
  step to 0.9rem and hold one line (the cells run ≈97px at 320, where a
  "Call 1234" at full size would wrap and grow its row), the hole cards
  cap at 22vw with the overlap at −38px (the list, not the cards, sets the
  box's first row at 320), and the list's card backs run 17×25. The log
  becomes the shock absorber: `max(3rem, min(25vh, 100dvh − 590px))` — the
  590px is the compressed stack's own budget, measured; the SE gets its 3rem
  peek and the roomier phones climb back to the full 25vh. The fields join
  the phone's 2.75rem tap-target set (the chat row is button-tall already,
  so its input grows into the row, not past it). Measured mid-hand on the
  actor's turn: 390×844 and 360×800 fit exactly (scrollHeight = the
  viewport, pageScroll 0), and 320×568's chat row lands at y554 with the
  fold in the log — the page scroll is the log below the fold, which is
  where it belongs.
- ~~**E. Landscape and desktop stay.**~~ — re-checked (2026-12-13), not
  assumed: the desktop probe is pixel-identical (the sweep's only diff is
  the stamp digits in the header's table name — same heights, same boxes),
  and the landscape query's undos hold against the new phone row — the list
  re-homes to `#main` (the probe reads `listHome: main` at 844×390), the
  box returns side-by-side, the caption rides above the track again, and
  mid-hand the controls and the chat sit above the fold. One pre-existing
  wrinkle surfaced on the way: a long table name wraps the header's
  identity line at ≥601px (the ellipsis is the phone query's), and the
  sweep's stamped names eat an extra 19px that way in landscape between
  hands — shipped behavior on both sides of the line, left as is.
- ~~**F. Verify with the geometry probe.**~~ — done (2026-12-13): the sweep
  ran the full set after the ride-up — 390×844, 360×800 and 320×568 all FIT
  mid-hand and between (chat above the fold, overflowX 0, the fold in the
  log at 320, every tap target ≥44px portrait), 844×390 unchanged from
  shipped, the nine-player table at 320 keeps its rows reachable (603px of
  content in the 160px cap, scrolling inside itself, the swap clickable,
  waiting and mid-hand alike), and the desktop probe is pixel-identical but
  for the stamp digits. The sweep's verdict is the backlog's own: the fold
  lands in the log, never above it.

### ~~Home table backlog (2026-12-13)~~ — all five shipped (2026-12-13)

The default table — "House Table" — is born lazily today: the first
nameless join opens it through `getOrCreate` (the registry sits empty
until then), and every removal path can take it down again — the last
player leaving (`beginHand`'s and `nextHand`'s empty checks, `standUp`'s
last-seat branch all ride `Lobby.remove`), the admin's Close, and the
admin's Delete. The rework: the home table exists from the server's first
moment and rides out everything — the registry is never empty, and no path
removes the home room. Items, in dependency order:

- ~~**A. The constant and the birth.**~~ — done (2026-12-13):
  `lobby.js` exports `HOME_TABLE = "House Table"` beside `DEFAULTS` and
  `MAX_PLAYERS`, the `Lobby` constructor creates it (`getOrCreate(HOME_TABLE)`
  once the deps land), so the table is born with the lobby's own options,
  and `handlers.js`'s join default rides the constant instead of its own
  literal.
- ~~**B. The removal guards.**~~ — done (2026-12-13): `Lobby.remove`
  spares the home room — its timers die as everywhere and the registry
  rebroadcasts, but the room stays and the sessions bound to it stay
  bound: no sweep, no `table-gone`. The spared room syncs on its way out
  of the empty checks (the seatless windows — the stander, the watchers —
  would otherwise freeze on the last snapshot, the callers returning
  without one). `deleteTable` and `closeTable` refuse it up front with
  the `home` error code ("the home table cannot be deleted" / "…closed"),
  before `persistStacks` or the sweep — the refusal after `not-found`,
  and for the close ahead of the `not-empty` count: the most specific
  answer wins. `createTable`'s `exists` refusal covers a second birth,
  and `beginHand`, `nextHand`, and `standUp` needed no change of their
  own — the guarded `remove` is the single funnel. The wrinkle the
  guards turned up: `Lobby.stand`'s stood push lands *after* `standUp`'s
  empty-check remove has already synced the spared room, so the stander's
  sit-down view rode a `stood: null` snapshot — `stand` now re-syncs
  after the entry is there to find.
- ~~**C. The registry flag and the admin page.**~~ — done (2026-12-13):
  `list()` rows carry `home` — a boolean on every row, the
  `escalation: null` precedent — and the admin page's table rows disable
  Close and Delete on it under a "The home table is permanent" title, the
  same "the server re-validates; these are the same gates it applies"
  mirror `renderTables` already runs for Start (the titles ride the
  render, next to the gates). The player-side lobby needed nothing: the
  home row is an ordinary joinable row, only never gone.
- ~~**D. The tests re-pinned.**~~ — done (2026-12-13): lobby.test — the
  birth (a fresh `fakeLobby` holds the home room, shaped by the lobby's
  options, a second birth refused), the remove-that-spares, the
  `deleteTable` refusal (ahead of the persist and the sweep), the
  `list()` rows' `home` field, and the busted rejoiner's emptied room
  staying put — its rebuild beat collapsed, the room was never gone.
  protocol.test — the registry on offer from the first `listTables`, the
  close and delete refusals over the wire with `home` (and `exists` on a
  second birth), `not-empty` re-pinned on a seated non-home table, the
  last-player-stand sweep moved to a non-home table (the sweep is still
  real: delete, close, and any non-home room emptied by its last stand),
  and the home stand's intact room — sessions stay bound, no `table-gone`
  is owed, the sit-down view arrives, the re-seat resumes the same room,
  and the watcher hears the re-seat in the room that never went (its
  socket runs a beat behind the stander's state push, so the test waits
  the event out). admin.test — the home row's Close and Delete dead, the
  non-home rows' alive.
- ~~**E. The docs.**~~ — done (2026-12-13): README — the Run-it
  paragraph and the rules bullet (the home table is there from the start,
  undeletable), the `tables` row's `home` field, the error-code table's
  `home` row, the admin `adminCloseTable`/`adminDeleteTable` rows, and
  the Room options' `deleteTable` note. NOTES carries the shipped entry.

### ~~Network-race audit backlog (from the 2026-12-13 audit)~~ — all six shipped (2026-12-13)

The single-threaded server has no data races in the classic sense — its
races are all interleavings of socket events, timer callbacks, and the
client's clock. The whole surface was audited against that frame
(`poker.js`, `engine/betting.js`, `server/*.js`, `client/*.js`): three
races were real and shipped 2026-12-13 (the entry above — the countdown
clocks' skew, the stacks flush's non-atomicity, and the offline intent
queue's stale replays); the six items below are what the audit left
open — and the pass of the same day shipped them, in the order below.

- ~~**A. A lost ack hangs the intent's promise forever.**~~ — done
  (2026-12-13): `emit()` carries `ACK_TIMEOUT_MS` (5s) — at the
  deadline, down, the intent re-queues for the reconnect (its tag and
  its promise ride along, so the flush replays it behind the resume;
  `flushPending` passes the tag through, so a re-queue re-queues against
  the moment the intent was issued for), up, a synthetic `{ ok: false,
  code: "timeout" }` answers and the wire logs it once like any ack
  failure. A late ack after the re-queue is swallowed. The hand-rolled
  timer beat `emitWithAck(...).timeout(ms)` — the re-queue needs the
  promise's resolve and the queue's own shape, not a rejection.
- ~~**B. The join's move path can strand a session — latent.**~~ — done
  (2026-12-13): the failure path got the cleanup — `sessions.delete`,
  the socket leaves the room, the `name-taken` ack as before. The
  restructure (the freeing after the seating) was the other option and
  the wrong one: the old seat's `standUp` persists the cash-out *before*
  the new table's `joinPlayer` reads the store, so the move's order is
  load-bearing. The protocol test forces the latent null (the room's
  `joinPlayer` patched) and pins the cleanup — the session gone, no
  seat taken, the socket out of the room — and the table carries on
  for the next join.
- ~~**C. `applyEvent`'s dedupe swallows genuine identical lines.**~~ —
  done (2026-12-13): the dedupe is gone, the second option — the feed
  keeps what the wire pushes and the next snapshot's tail reconciles
  it, as it always did for duplicated pushes. The client test re-pinned:
  the identical lines in one millisecond both land, the snapshot's tail
  reconciles the feed.
- ~~**D. `Sessions.bySocket` is an O(n) scan per message.**~~ — done
  (2026-12-13): the reverse index — `bySocketId` (socketId → playerId),
  kept on bind (a rebind moves the entry, the old id's goes with it),
  disconnect, and delete (each guarded by id, so a newer binding's
  entry survives), and `bySocket()` answers in one step. The
  unreachable corner the scan excused (two sessions on one socket id)
  stays noted: the map's last writer wins, as the walk's first hit did.
- ~~**E. `Table.stand()` repairs `b.startIdx`, and nothing reads it after
  construction.**~~ — done (2026-12-13): the repair is struck — the
  comment in `stand()`'s mid-hand block says the repaired pair is
  `hasActed` and `current`, and `startIdx` is the `Betting`
  constructor's own bookkeeping, so the next reader doesn't hunt for
  the consumer.
- ~~**F. The grace timer's room resolution deserves its invariant
  written down.**~~ — done (2026-12-13): both — the callback captures
  the room it armed against (`graceRoom`), so a future path removing a
  room without a sweep stands the seat up in the room it belonged to,
  never a re-created namesake, and the invariant is written down at
  both ends (the timer's comment in `handlers.js`, the sweep's in
  `lobby.js` — "the capture is the belt, the sweep the braces"). The
  protocol test grows the unswept removal directly (the registry loses
  the room, a namesake is born, the lapse stands the seat in the
  captured room — whose empty-check removal then takes the namesake's
  registry entry, by name).

Verified sound along the way — don't re-audit from scratch: the grace
timer's `if(s.socketId) return` re-check against the reconnect, and the
timer's death on every session-removal path (`sessions.delete`, the
sweep, `clearGrace` on close); the replaced socket (the old socket's
disconnect is a `me()` no-op, and the join evicts the old socket from the
old session's room); the timer re-arm discipline (`armTurn` clears and
re-arms on every path — action, stand, set-away, timeout — `onHandOver`
kills the turn timer, and the start timer funnels through
`cancelStart`/`scheduleStart` with the gate re-checked every time); the
result timer versus the empty-table showdown (`standUp` holds the room
through showdown; `nextHand`'s empty check removes it); the
server-authoritative actions (a stale client raise clamps to `raiseMax`,
a sub-minimum raise is rejected by the engine — an ack error, never
corruption); the mid-hand `stand()` index repairs (`hasActed` splice,
the `current` repair including the nobody-can-act `next = -1` case, the
button follow) and `evaluateStreet`'s live/done/runout paths; the
move-before-bind ordering in `join` (the session points at the new table
before the old room's `standUp` can sweep it); the stacks' write
ordering (the cash-out save before the new table's `joinPlayer` reads
it, `persistStacks` between hands, the admin's overrides persisting at
once); and the turn-versus-grace ordering (the 30s turn timer folds a
disconnected actor well inside the 120s grace that would stand them).
