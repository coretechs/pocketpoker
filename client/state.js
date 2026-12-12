// client/state.js — the single mutable state snapshot, fed by server events.
//
// STATE.snapshot is the latest sanitized `state` payload; everything the
// renderer draws is derived from it plus the live event log.

export const STATE = {
	playerId: "",
	playerName: "",
	tableName: "",
	socketConnected: false,
	snapshot: null,     // latest `state` payload, or null when not seated
	tables: [],         // lobby registry: the tables on offer
	log: [],            // message log: snapshot tail, extended by live events
	peek: false,        // hole cards toggled face-up
	spectator: false    // joined as a watcher: no seat, no hole cards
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
	STATE.log = s.log.slice();
	notify();
}

export function applyEvent (e) {
	// live log line; the next snapshot reconciles the tail
	let last = STATE.log[STATE.log.length - 1];
	if(!last || last.at !== e.at || last.text !== e.text) {
		STATE.log.push(e);
		if(STATE.log.length > 50) STATE.log.splice(0, STATE.log.length - 50);
		notify();
	}
}

export function applyError (e) {
	applyEvent({ at: Date.now(), text: "⚠ " + e.message, kind: "error" });
}

export function applyConnection (connected) {
	STATE.socketConnected = connected;
	notify();
}

// the lobby registry from the server: every table on offer, live
export function applyTables (tables) {
	STATE.tables = tables || [];
	notify();
}

export function togglePeek () {
	STATE.peek = !STATE.peek;
	notify();
}

// back to the join screen after an explicit leave
export function clearSeat () {
	STATE.snapshot = null;
	STATE.tableName = "";
	STATE.playerName = "";
	STATE.peek = false;
	STATE.spectator = false;
	sessionStorage.removeItem("playerName");
	sessionStorage.removeItem("spectator");
	sessionStorage.removeItem("tableName");
	notify();
}

// back to the lobby after leaving a table: the seat clears, the name stays
export function clearTable () {
	STATE.snapshot = null;
	STATE.tableName = "";
	STATE.peek = false;
	STATE.spectator = false;
	sessionStorage.removeItem("spectator");
	sessionStorage.removeItem("tableName");
	notify();
}