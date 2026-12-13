// server/handlers.js — protocol v1: validated socket handlers.
//
// client → server: joinLobby, listTables, join (optional spectator flag),
// leave, sit, start, action, chat
// server → client: state (sanitized snapshot), tables (lobby registry),
// event (log line), error
//
// Every handler validates its payload and answers through the socket.io ack;
// the room does the state work and syncs snapshots to all seated sockets.
// Spectators join the same rooms through a "spectator" session: they receive
// snapshots and log lines but hold no seat and act in nothing.

const { MAX_PLAYERS } = require("./lobby.js");

const ACTIONS = [ "fold", "check", "call", "raise", "allin" ];

// socket-level tracing: set DEBUG=1 to see raw socket errors
const DEBUG = !!process.env.DEBUG;

function str (value, max) {
	return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max ? value.trim() : null;
}

function fail (socket, ack, code, message) {
	socket.emit("error", { code: code, message: message });
	if(typeof ack === "function") ack({ ok: false, code: code, message: message });
}

function done (ack, data) {
	if(typeof ack === "function") ack(data);
}

function wire (io, lobby, sessions, options) {
	io.on("connection", socket => {

		const me = () => sessions.bySocket(socket.id);

		// the lobby registry: on demand, and broadcast whenever tables change
		const listTables = (payload, ack) => done(ack, { ok: true, tables: lobby.list() });
		socket.on("listTables", listTables);
		socket.on("joinLobby", listTables);

		socket.on("join", (payload, ack) => {
			let playerId = payload && str(payload.playerId, 64),
				name = payload && str(payload.name, 24),
				tableName = (payload && str(payload.tableName, 32)) || "House Table",
				spectator = !!(payload && payload.spectator);

			if(!playerId || !name) return fail(socket, ack, "bad-payload", "playerId and name are required");

			let existing = sessions.get(playerId),
				room = lobby.getOrCreate(tableName);

			// a full table refuses a fresh joiner — but a seated player
			// resuming their own seat always gets through, and spectators
			// take no seat, so neither counts against the cap
			if(!spectator && room.seatOf(playerId) < 0 && room.table.players.length >= MAX_PLAYERS) {
				return fail(socket, ack, "table-full", "the table holds " + MAX_PLAYERS + " players");
			}

			// a name clash at the new table refuses the join before anything
			// is freed: the old seat must survive a failed join
			if(!spectator && room.table.players.some(p => p.id !== playerId && p.name === name)) {
				return fail(socket, ack, "name-taken", "another player already sits under that name");
			}

			// moving tables: free the old seat first (a no-op for spectators).
			// This also persists the cash-out stack, so the seat at the new
			// table picks the leaver's real chips up from the store
			if(existing && existing.tableName && existing.tableName !== tableName) {
				let old = lobby.get(existing.tableName);
				if(old) old.standUp(playerId);
			}

			let wasSeated = room.seatOf(playerId) >= 0,
				reconnecting = wasSeated && !!existing;

			if(spectator) {
				// watchers take no seat: one left over from a player session stands
				if(wasSeated) room.standUp(playerId);
			}
			else if(!room.joinPlayer(playerId, name)) return fail(socket, ack, "name-taken", "another player already sits under that name");

			// the log line below reads the session's old type, so it has to be
			// captured before the bind overwrites it: a player flipping to
			// spectate is a fresh watch, not a reconnect
			let wasSpectator = existing && existing.type === "spectator",
				oldSocket = existing && existing.socketId && existing.socketId !== socket.id ? existing.socketId : null;
			sessions.bind(playerId, name, socket.id, tableName, spectator ? "spectator" : "player");
			socket.join(room.roomName());

			if(oldSocket) {
				io.to(oldSocket).emit("error", { code: "replaced", message: "the player reconnected from another connection" });
				let prev = io.sockets.sockets.get(oldSocket);
				if(prev) prev.leave(room.roomName());
			}

			clearTimeout(existing && existing.graceTimer);
			if(existing) {
				existing.graceTimer = null;
				existing.graceEndsAt = null;
			}

			room.logLine(
				spectator
					? name + (wasSpectator ? " reconnects" : " joins to watch")
					: name + (reconnecting ? " reconnects" : " joins") + (wasSeated ? "" : " and takes a seat"),
				"join");
			room.sync();
			lobby.broadcastTables();
			done(ack, { ok: true });

			if(room.status === "waiting") room.scheduleStart();
		});

		socket.on("leave", (payload, ack) => {
			let s = me();
			if(!s) return fail(socket, ack, "not-seated", "you are not at a table");

			let room = lobby.get(s.tableName);
			sessions.delete(s.id);
			socket.leave(room ? room.roomName() : "");

			if(room) room.standUp(s.id);
			lobby.broadcastTables();
			done(ack, { ok: true });
		});

		socket.on("sit", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			let seat = payload && Number.isInteger(payload.seat) ? payload.seat : NaN;
			let result = room.swapSeats(s.id, seat);
			if(!result.ok) return fail(socket, ack, result.code, result.message);
			done(ack, { ok: true });
		});

		socket.on("start", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			if(room.status !== "waiting") return fail(socket, ack, "in-hand", "a hand is already in progress");
			if(room.table.players.length < 2) return fail(socket, ack, "too-few", "at least two players are needed");

			let dealer = room.dealer();
			if(!dealer || dealer.id !== s.id) return fail(socket, ack, "not-dealer", "only the dealer can start a hand");

			// beginHand also stands short stacks; the hand may still be too small
			if(!room.beginHand()) return fail(socket, ack, "too-few", "at least two players are needed");
			done(ack, { ok: true });
		});

		socket.on("action", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			let type = payload && str(payload.type, 10),
				to = payload && typeof payload.to === "number" ? payload.to : undefined;

			if(!type || !ACTIONS.includes(type)) return fail(socket, ack, "bad-action", "unknown action: " + type);
			if(to !== undefined && (!isFinite(to) || to < 0)) return fail(socket, ack, "bad-payload", "raise amount must be a positive number");

			let result = room.applyAction(s.id, type, to);
			if(!result.ok) return fail(socket, ack, result.code, result.message);
			done(ack, { ok: true });
		});

		socket.on("chat", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			let text = payload && str(payload.text, 200);
			if(!text) return fail(socket, ack, "bad-payload", "text is required");

			room.logLine(s.name + ": " + text, "chat");
			done(ack, { ok: true });
		});

		socket.on("disconnect", () => {
			let s = me();
			if(!s) return;

			sessions.disconnect(s);
			let room = lobby.get(s.tableName);
			if(!room) {
				// a dangling table name — the room went away under the socket
				// (the admin stand of the last seated player, or any future
				// path): there is no seat to grace, and the session would sit
				// in the registry forever, so it goes now
				sessions.delete(s.id);
				lobby.broadcastTables();
				return;
			}

			room.sync(); // show the seat as disconnected

			// hold the seat for a grace period, then stand the player up
			clearTimeout(s.graceTimer);
			s.graceTimer = setTimeout(() => {
				s.graceTimer = null;
				if(s.socketId) return; // reconnected in the meantime
				let live = lobby.get(s.tableName);
				sessions.delete(s.id);
				if(live) live.standUp(s.id);
				lobby.broadcastTables();
			}, options.graceMs);
			s.graceEndsAt = Date.now() + options.graceMs;
			s.graceTimer.unref();
		});

		socket.on("error", e => {
			if(DEBUG) console.log("[server] socket error: " + socket.id + ": " + e);
		});
	});
}

module.exports = { wire: wire };