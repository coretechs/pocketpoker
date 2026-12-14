// client/state.js — the single mutable state snapshot, fed by server events.
//
// STATE.snapshot is the latest sanitized `state` payload; everything the
// renderer draws is derived from it plus the live event log.

import { clearPending, browse } from "./actions.js";

export const STATE = {
	playerId: "",
	playerName: "",
	// the login's other half: the password the gate takes with the name,
	// stored beside it — the pair *is* the account, nothing about it stored
	// server-side, and the id the pair derives rides playerId
	playerPassword: "",
	tableName: "",
	// the bank's figure: the player's off-table balance in chips, riding the
	// acks (the join's, the leave's, the browse's) — null while no figure is
	// known (a first render, or a bankless server), and the lobby's line
	// steps down with it
	bank: null,
	// the locked tables' passwords, keyed by table name and kept in memory
	// only: the lobby's join prompt fills an entry, actions.js's join rides
	// it, and a wrong one is forgotten by the ack — never localStorage
	tablePasswords: {},
	socketConnected: false,
	snapshot: null,     // latest `state` payload, or null when not seated
	tables: [],         // lobby registry: the tables on offer
	players: [],        // the lobby's connected players: name, table, and what they do there
	log: [],            // game log: snapshot tail, extended by live events
	chat: [],           // chat lines — their own feed, with their own cap
	peek: false,        // hole cards toggled face-up
	spectator: false,   // joined as a watcher: no seat, no hole cards
	serverVersion: null, // the version this page first connected to
	// the server's clock minus this page's, from the hello: the snapshots'
	// deadlines (turnEndsAt, startsAt, the escalation's next.at) ride the
	// wire as server epochs, and the countdowns tick against this page's
	// Date.now() — the offset keeps a skewed clock from misreading them
	serverOffset: 0
};

const listeners = [];

export function onChange (fn) {
	listeners.push(fn);
}

export function notify () {
	for(let fn of listeners) fn(STATE);
}

// your own seat row, or null when not seated
export function me () {
	let s = STATE.snapshot;
	return s ? s.players.find(p => p.id === STATE.playerId) || null : null;
}

export function applyState (s) {
	STATE.snapshot = s;
	STATE.tableName = s.table;
	// the server's one log carries both feeds; they split here. The game log
	// takes the snapshot's non-chat tail wholesale — its own lines refill the
	// feed a snapshot's window still shows. The chat splits too, but merges
	// instead of replacing: the snapshot's tail is only the combined log's
	// last `snapshotLog` lines, so a wholesale tail would evict the pane's
	// chat lines the combined log had rotated out — the very thing the
	// feeds' split exists to prevent. The snapshot's chat lines are the
	// catch-up: lines the pane already carries stay (a line keys on its
	// `at`+text, so none doubles), lines it missed join, and the feed sorts
	// by arrival — a catch-up line older than the newest lands in its place,
	// not after it. Lines carry the table they landed at, so a move to
	// another table starts the feed over rather than mixing two tables'
	// talk into one window. Each feed keeps its own cap of fifty.
	STATE.log = s.log.filter(e => e.kind !== "chat");
	let seen = new Set(),
		mine = STATE.chat.filter(e => e.table === s.table);
	for(let e of mine) seen.add(e.at + "\u0000" + e.text);
	let merged = mine.concat(s.log.filter(e => e.kind === "chat")
		.filter(e => !seen.has(e.at + "\u0000" + e.text))
		.map(e => Object.assign({}, e, { table: s.table })));
	merged.sort((a, b) => a.at - b.at);
	STATE.chat = merged.slice(-50);
	notify();
}

export function applyEvent (e) {
	// a live log line — chat routes to its own feed, tagged with the table
	// it landed at (applyState's merge keys lines by table). No dedupe here:
	// two genuine lines can share a millisecond and a text, and an (at,
	// text) key swallowed the second. The game log's next snapshot
	// reconciles a duplicated push away wholesale; the chat feed merges
	// across snapshots now, so its doubled line stays until the cap evicts
	// it — the rarer evil of the two
	let feed = e.kind === "chat" ? STATE.chat : STATE.log;
	if(e.kind === "chat") e.table = STATE.tableName;
	feed.push(e);
	if(feed.length > 50) feed.splice(0, feed.length - 50);
	notify();
}

export function applyError (e) {
	// the replaced push: another window of this browser — the stored
	// identity is shared — took the seat. This window's view is a ghost:
	// step back to the lobby so it cannot act on a seat it no longer holds.
	// The stored identity stays untouched: the live window owns it now.
	if(e && e.code === "replaced") {
		applyEvent({ at: Date.now(), text: "⚠ another window took over this player — this window steps back to the lobby", kind: "error" });
		STATE.snapshot = null;
		STATE.tableName = "";
		STATE.peek = false;
		STATE.spectator = false;
		clearPending(); // the queued intents were bound to the seat that just went
		notify();
		// the window holds the lobby screen now: with the pair in hand it
		// browses again, its presence noted beside the live window's seat —
		// the column dedupes on the player, so the row waits its turn
		if(STATE.playerName && STATE.playerPassword) browse();
		return;
	}
	// the table-gone push: the room the session was bound to went away
	// under it — the admin's close or delete; a room outlives its players.
	// Without this the window freezes on the dead table's last
	// snapshot with every action failing not-seated, so it steps back to
	// the lobby the way clearTable does: the name stays, the dead table's
	// name does not
	if(e && e.code === "table-gone") {
		applyEvent({ at: Date.now(), text: "⚠ " + (e.message || "the table closed") + " — back to the lobby", kind: "error" });
		clearTable();
		return;
	}
	// the kicked push: the admin's kick took the seat and the session — the
	// window steps back to the lobby the way clearTable does, the name kept
	// and the table's name not. The rejoin stays open: the kick clears the
	// seat, not the door
	if(e && e.code === "kicked") {
		applyEvent({ at: Date.now(), text: "⚠ " + (e.message || "kicked by the admin") + " — back to the lobby", kind: "error" });
		clearTable();
		return;
	}
	applyEvent({ at: Date.now(), text: "⚠ " + e.message, kind: "error" });
}

export function applyConnection (connected) {
	STATE.socketConnected = connected;
	notify();
}

// the server's hello on (re)connection: its version, and the server's clock.
// A hello that differs from the one this page first connected to means the
// server restarted underneath it — the page wears the old build's CSS and JS,
// so it reloads to pick the new one up (the stored identity resumes the seat
// on the fresh page's reconnect). The `now` sets the countdown offset: the
// deadlines are server epochs, the ticks are this page's Date.now(). Returns
// true when the page should reload; the first hello only records.
export function applyHello (version, now) {
	if(typeof now === "number" && isFinite(now)) STATE.serverOffset = now - Date.now();
	if(STATE.serverVersion !== null && version !== STATE.serverVersion) return true;
	STATE.serverVersion = version;
	return false;
}

// the lobby registry from the server: every table on offer, live
export function applyTables (tables) {
	STATE.tables = tables || [];
	notify();
}

// the bank's figure from an ack: the player's off-table balance. A figure
// that is not a number leaves the last one standing rather than blanking
// the lobby's line — the bankless server's nulls simply never rise above it
export function applyBank (n) {
	if(typeof n === "number" && isFinite(n)) {
		STATE.bank = n;
		notify();
	}
}

// the lobby's connected players from the server: every session holding a
// live socket, and every lobby browser beside them, live. A push without
// one leaves the list empty rather than stale, the registry's own rule
export function applyPlayers (players) {
	STATE.players = players || [];
	notify();
}

export function togglePeek () {
	STATE.peek = !STATE.peek;
	notify();
}

// back to the lobby after an explicit leave: the seat clears, the login
// identity stays — the name is the login's, asked at the gate once, and
// leaving a table is not signing out. One clearing seen from two callers'
// names — actions' leave rides clearSeat, the error pushes clearTable — so
// one rides the other rather than the two bodies drifting apart
export function clearSeat () {
	clearTable();
}

// back to the lobby after leaving a table: the seat clears, the name stays
export function clearTable () {
	STATE.snapshot = null;
	STATE.tableName = "";
	STATE.peek = false;
	STATE.spectator = false;
	clearPending();
	localStorage.removeItem("spectator");
	localStorage.removeItem("tableName");
	notify();
	// the window now holds the lobby screen: with the pair in hand, browse
	// again so the browser's presence takes its place on the players' lists
	// (the leave's own ack carries the bank, not the column — this is the
	// column's news). An anonymous page holds nothing to note: the connect's
	// own browse covers the first visit, and the gate's answer re-browses
	if(STATE.playerName && STATE.playerPassword) browse();
}

// the sign-out: the seat clears and the login goes with it — the name, its
// password, the id the pair derived, the remembered table passwords, the
// bank's figure (the next account's money, not this one's — the stale figure
// would otherwise show behind the gate until the re-browse's ack lands),
// and both feeds, the next login a stranger's. The id is the login's now,
// not the browser's: the account and the browser's key are one, so it
// leaves with the pair, and the gate rises over an empty prompt.
export function clearIdentity () {
	STATE.snapshot = null;
	STATE.tableName = "";
	STATE.peek = false;
	STATE.spectator = false;
	STATE.playerName = "";
	STATE.playerPassword = "";
	STATE.playerId = "";
	STATE.bank = null;
	STATE.log = [];
	STATE.chat = [];
	STATE.tablePasswords = {};
	clearPending();
	localStorage.removeItem("playerName");
	localStorage.removeItem("playerPassword");
	localStorage.removeItem("playerId");
	localStorage.removeItem("tableName");
	localStorage.removeItem("spectator");
	notify();
}