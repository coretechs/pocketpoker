// server/connection.js — session registry: playerId ↔ socket binding.
//
// Sessions are keyed by the stable playerId the client keeps in sessionStorage,
// so a reconnect resumes the same seat. The Map dedupes by playerId; grace
// timers (armed by the handlers on disconnect) bound the registry, and their
// deadlines (graceEndsAt) feed the admin's session view.
//
// Every session is a "player" or a "spectator": spectators watch a table
// through the same binding but never take a seat.

class Sessions {
	constructor () {
		this.byPlayer = new Map();
	}

	// bind (or rebind) a session to a live socket, replacing any previous binding
	bind (playerId, name, socketId, tableName, type) {
		let s = this.byPlayer.get(playerId) || { id: playerId, name: name, socketId: null, tableName: null, type: "player", graceTimer: null, graceEndsAt: null };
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
		for(let s of this.byPlayer.values()) {
			if(s.socketId === socketId) return s;
		}
		return undefined;
	}

	// detach the socket but keep the seat: a reconnect resumes it
	disconnect (session) {
		session.socketId = null;
	}

	// forget a session entirely (explicit leave); clears any grace timer
	delete (playerId) {
		let s = this.byPlayer.get(playerId);
		if(s) {
			clearTimeout(s.graceTimer);
			s.graceTimer = null;
			s.graceEndsAt = null;
			this.byPlayer.delete(playerId);
		}
		return s;
	}

	// drop every grace timer: the server is closing, so no disconnected seat
	// stands itself up — and writes the stacks file — from the far side of it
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