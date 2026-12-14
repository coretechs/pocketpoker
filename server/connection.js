// server/connection.js — session registry: playerId ↔ socket binding.
//
// Sessions are keyed by the account's id — the sha256 of the name-and-
// password pair, derived on every join (the same key the client remembers as
// playerId) — so a reconnect, the same pair answering, resumes the same
// seat. The Map dedupes by playerId; grace
// timers (armed by the handlers on disconnect) bound the registry, and their
// deadlines (graceEndsAt) feed the admin's session view.
//
// Every session is a "player" or a "spectator": spectators watch a table
// through the same binding but never take a seat.

class Sessions {
	constructor () {
		this.byPlayer = new Map();
		// the reverse index: socketId → playerId. Every handler's me()
		// resolves a socket to its session, which an O(n) walk of the
		// registry did per message; the map answers in one step. (Two
		// sessions on one socket id stay unreachable from the shipped
		// client — the map's last writer wins, as the walk's first hit
		// used to; the sweep that would evict them is the connection
		// audit's noted, unreachable corner.)
		this.bySocketId = new Map();
	}

	// bind (or rebind) a session to a live socket, replacing any previous binding
	bind (playerId, name, socketId, tableName, type) {
		let s = this.byPlayer.get(playerId) || { id: playerId, name: name, socketId: null, tableName: null, type: "player", graceTimer: null, graceEndsAt: null };
		// the index follows the binding: a rebind to a new socket moves
		// the entry, and the old id's entry goes with it
		if(s.socketId && s.socketId !== socketId) this.bySocketId.delete(s.socketId);
		this.bySocketId.set(socketId, playerId);
		s.name = name;
		s.socketId = socketId;
		s.tableName = tableName;
		s.type = type === "spectator" ? "spectator" : "player";
		this.byPlayer.set(playerId, s);
		return s;
	}

	get (playerId) {
		return this.byPlayer.get(playerId);
	}

	bySocket (socketId) {
		let id = this.bySocketId.get(socketId);
		return id === undefined ? undefined : this.byPlayer.get(id);
	}

	// detach the socket but keep the seat: a reconnect resumes it
	disconnect (session) {
		// the index goes with the socket: a late message on the old
		// socket must miss, not resolve to a seatless session
		if(session.socketId && this.bySocketId.get(session.socketId) === session.id) {
			this.bySocketId.delete(session.socketId);
		}
		session.socketId = null;
	}

	// forget a session entirely (explicit leave); clears any grace timer
	delete (playerId) {
		let s = this.byPlayer.get(playerId);
		if(s) {
			clearTimeout(s.graceTimer);
			s.graceTimer = null;
			s.graceEndsAt = null;
			if(s.socketId && this.bySocketId.get(s.socketId) === s.id) this.bySocketId.delete(s.socketId);
			this.byPlayer.delete(playerId);
		}
		return s;
	}

	// drop every grace timer: the server is closing, so no disconnected seat
	// stands itself up from the far side of it
	clearGrace () {
		for(let s of this.byPlayer.values()) {
			clearTimeout(s.graceTimer);
			s.graceTimer = null;
			s.graceEndsAt = null;
		}
	}

	// the registry as the admin sees it: one plain entry per session
	list () {
		return [ ...this.byPlayer.values() ].map(s => ({
			id: s.id,
			name: s.name,
			tableName: s.tableName,
			type: s.type,
			socketId: s.socketId,
			graceEndsAt: s.graceEndsAt
		}));
	}
}

module.exports = { Sessions: Sessions };