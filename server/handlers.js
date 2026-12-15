// server/handlers.js — protocol v1: validated socket handlers.
//
// client → server: joinLobby, listTables, join (the name-and-password pair,
// optional spectator flag, table password, and buy-in), leave, start, action, show, away, chat
// server → client: hello (this boot's version, and the server's clock),
// state (sanitized snapshot), tables (lobby registry), players (the lobby's
// connected players), event (log line), error (the un-acked pushes only)
//
// Every handler validates its payload and answers through the socket.io ack;
// the room does the state work and syncs snapshots to all seated sockets.
// Failures ride the ack alone — the "error" event is reserved for the
// pushes that answer no ack (replaced, table-gone), so one failure never
// reaches the client twice.
// Spectators join the same rooms through a "spectator" session: they receive
// snapshots and log lines but hold no seat and act in nothing.

const crypto = require("node:crypto"),
	{ MAX_PLAYERS } = require("./lobby.js"),
	{ samePassword } = require("./admin.js");

const ACTIONS = [ "fold", "check", "call", "raise", "allin" ];

// socket-level tracing: set DEBUG=1 to see raw socket errors
const DEBUG = !!process.env.DEBUG;

function str (value, max) {
	return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max ? value.trim() : null;
}

function fail (socket, ack, code, message) {
	// the ack is the failure's only channel: the client's intent() logs the
	// ack's message, and the "error" event stays reserved for the un-acked
	// pushes (replaced, table-gone) — emitting both doubled every failure in
	// the log whenever the two handlers straddled a millisecond tick
	if(typeof ack === "function") ack({ ok: false, code: code, message: message });
}

function done (ack, data) {
	if(typeof ack === "function") ack(data);
}

// the account's id: the sha256 hex of the NUL-separated pair. The pair is the
// login identity and nothing is stored — the id is derived on every join and
// every browse, and the session, the seat, and the bank all key on it. The
// NUL keeps the pair unambiguous; a name or password carrying one is the
// accepted edge
function accountId (name, password) {
	return crypto.createHash("sha256").update(name + "\u0000" + password).digest("hex");
}

// the password's shape, as the wire hands it: a numeric payload String-coerces
// (a numeric password rides, never truncated, as the pin's did), then trims
function wirePassword (payload) {
	return payload && payload.accountPassword !== undefined && payload.accountPassword !== null ? String(payload.accountPassword).trim() : null;
}

function wire (io, lobby, sessions, options, version) {
	io.on("connection", socket => {

		// hello: this boot's version, on every (re)connection. The client
		// compares it against the one its page first saw — a disagreement
		// means the server restarted underneath it, the page wears the old
		// build's CSS and JS, and it reloads to pick the new one up. The
		// `now` is the server's clock: the snapshots' deadlines (turnEndsAt,
		// startsAt, the escalation's next.at) ride the wire as server epochs,
		// and the client ticks them against its own Date.now() — the offset
		// it derives from this keeps a skewed clock from misreading them.
		socket.emit("hello", { version: version, now: Date.now() });

		const me = () => sessions.bySocket(socket.id);

		// the lobby registry: on demand, and broadcast whenever tables change.
		// The ack carries the connected players alongside, so a page's first
		// lobby view has both without waiting for a push — and the pair's
		// derived id and the bank's figure when it rides the payload (an
		// anonymous browse answers nulls; the bank read's lazy grant rides the
		// save, dirty-gated)
		const listTables = (payload, ack) => {
			let bank = lobby.deps.bank,
				name = payload && str(payload.name, 24),
				password = wirePassword(payload),
				id = name && password ? accountId(name, password) : null;
			// one read: the lazy grant rides it, the save flushes it, and the
			// ack carries the same figure — a second read would grant, save,
			// and read again for the number already in hand
			let balance = bank && id ? bank.balanceOf(id) : null;
			if(bank) bank.save();
			// the browse's presence: a pair-bearing browse holds the lobby
			// screen, and the browser takes its place on the players' lists —
			// its own ack rides below, the broadcast the news to every other
			// window. An anonymous browse holds no identity: any presence the
			// socket held goes with it
			let changed = id ? lobby.notePresence(socket.id, id, name) : lobby.forgetPresence(socket.id);
			if(changed) lobby.broadcastTables();
			done(ack, { ok: true, tables: lobby.list(), players: lobby.connectedPlayers(), bank: balance, id: id });
		};
		socket.on("listTables", listTables);
		socket.on("joinLobby", listTables);

		socket.on("join", (payload, ack) => {
			let name = payload && str(payload.name, 24),
				password = wirePassword(payload),
				tableName = (payload && str(payload.tableName, 32)) || lobby.homeName,
				spectator = !!(payload && payload.spectator),
				tablePassword = payload && str(payload.password, 64),
				// the fresh seat's buy-in: the chips the player chose to
				// bring from the bank when the lobby asked. Absent, the seat
				// takes the default; a junk ask is a refused payload, not a
				// silent default — the number came from a prompt
				chips = payload && payload.chips !== undefined && payload.chips !== null ? payload.chips : undefined;

			if(!name || !password) return fail(socket, ack, "bad-payload", "name and password are required");
			if(password.length > 64) return fail(socket, ack, "bad-payload", "the password is at most 64 characters");
			if(chips !== undefined && (!Number.isInteger(chips) || chips < 0)) {
				return fail(socket, ack, "bad-payload", "the buy-in must be a whole number of at least 0");
			}

			// the pair *is* the account: the id is derived here, stored
			// nowhere, and keys the session, the seat, and the bank. A wrong
			// password isn't wrong — it's another account; the per-table
			// name-taken guard below still refuses the second one wherever the
			// name sits
			let playerId = accountId(name, password);

			let existing = sessions.get(playerId),
				// the table must already exist: rooms are born from the admin's
				// create line and the lobby's seeding from tables.json, never
				// from a join. A name the registry does not know — a page
				// reloaded onto a table since deleted, its stored name stale —
				// falls back to the home table, and the snapshot carries the
				// corrected name to the window from there.
				room = lobby.get(tableName) || lobby.get(lobby.homeName);
			// a lobby that seeded no tables (an empty or unreadable
			// tables.json) has no home to fall back to — the join refuses
			// rather than stranding a bound-without-a-seat session
			if(!room) return fail(socket, ack, "no-table", "the lobby holds no table to seat at");
			tableName = room.name;

			// the locked table's gate: a fresh joiner — seated or watching —
			// must carry the password, compared in constant time like the
			// admin's. A session already bound to this table resumes without
			// it: the password was given once, and the reconnect and the moved
			// window ride the seat, not the gate. The refusal answers before
			// the seat checks — a wrong password is the more specific news.
			if(room.password && !(existing && existing.tableName === tableName)) {
				if(!tablePassword) return fail(socket, ack, "password-required", "this table asks for a password");
				if(!samePassword(tablePassword, room.password)) return fail(socket, ack, "bad-password", "wrong password");
			}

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

			// the join's reads of the session's old state — the room it leaves,
			// the log line's old type, the socket it replaces — happen before the
			// bind overwrites them: a player flipping to spectate is a fresh
			// watch, not a reconnect
			let oldTable = existing && existing.tableName,
				wasSpectator = existing && existing.type === "spectator",
				oldSocket = existing && existing.socketId && existing.socketId !== socket.id ? existing.socketId : null;

			// the session re-binds to the new table up front, before the move
			// below frees the old seat: the binding is the table the join lands
			// on, whatever the old room does with the freed seat — a moved
			// window's session never points back at a table it has left. The
			// socket's lobby presence goes with the bind: the session is the
			// player now, the browser's row yields to it
			lobby.forgetPresence(socket.id);
			sessions.bind(playerId, name, socket.id, tableName, spectator ? "spectator" : "player");
			socket.join(room.roomName());

			// moving tables: free the old seat first (a no-op for spectators).
			// The move's stand cashes the old seat out to the bank and the new
			// table's seat buys in from the balance — the move re-buys like any
			// leave and join
			if(oldTable && oldTable !== tableName) {
				let old = lobby.get(oldTable);
				if(old) old.standUp(playerId);
				// …and the socket leaves the old room with the seat: a moved
				// socket that stays subscribed keeps receiving the old table's
				// log lines, which then accumulate with no snapshot to
				// reconcile them
				socket.leave("table:" + oldTable);
			}

			let wasSeated = room.seatOf(playerId) >= 0,
				reconnecting = wasSeated && !!existing;

			if(spectator) {
				// watchers take no seat: one left over from a player session stands
				if(wasSeated) room.standUp(playerId);
			}
			else if(!room.joinPlayer(playerId, name, chips)) {
				// joinPlayer's nulls are the name-clash cases the pre-checks
				// above already refuse, so today this is latent — but the
				// session is bound to the new table and the old seat is
				// already freed: clean up instead of stranding a
				// bound-without-a-seat session in the registry forever, and
				// put the browser's presence back — the refused window stays
				// on the lobby screen, and the lists should still see it
				sessions.delete(playerId);
				socket.leave(room.roomName());
				lobby.notePresence(socket.id, playerId, name);
				return fail(socket, ack, "name-taken", "another player already sits under that name");
			}

			if(oldSocket) {
				io.to(oldSocket).emit("error", { code: "replaced", message: "the player reconnected from another connection" });
				let prev = io.sockets.sockets.get(oldSocket);
				// the replaced socket is a member of the old session's room, not
				// the new one's: a move+replace must evict it from there, or its
				// ghost window stays subscribed to the dead table's log
				if(prev) prev.leave("table:" + (oldTable || tableName));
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
			// the bank's figure after the join's movements: a seated fresh
			// joiner's buy-in already rode the seat's birth, a spectator's
			// first visit's grant rides this read (which also keeps the
			// entry's name current — a rename lands here)
			let bank = lobby.deps.bank,
				balance = bank ? bank.balanceOf(playerId, name) : null;
			if(bank) bank.save();
			done(ack, { ok: true, id: playerId, bank: balance });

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
			// the bank's figure after the leave's credit: the cash-out rode
			// the stand, and the read keeps the entry's name current
			let bank = lobby.deps.bank;
			done(ack, { ok: true, bank: bank ? bank.balanceOf(s.id, s.name) : null });
		});

		socket.on("start", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			// the room's own start gate, named: in-hand, too-few, or the
			// away seat the hand waits for — a disconnected seat holds its
			// grace, and a hand never deals to it
			let refusal = room.startRefusal();
			if(refusal) return fail(socket, ack, refusal.code, refusal.message);

			let dealer = room.dealer();
			if(!dealer || dealer.id !== s.id) return fail(socket, ack, "not-dealer", "only the dealer can start a hand");

			// beginHand also sits out short stacks; the hand may still be too small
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

		socket.on("show", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			let result = room.setShow(s.id);
			if(!result.ok) return fail(socket, ack, result.code, result.message);
			done(ack, { ok: true });
		});

		socket.on("away", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			// the sit-out toggle: out of the rounds or back in. Mid-hand the
			// fold rides with it; the seat, the chips, and the session stay
			let result = room.setAway(s.id, !!(payload && payload.away));
			if(!result.ok) return fail(socket, ack, result.code, result.message);
			done(ack, result);
		});

		socket.on("chat", (payload, ack) => {
			let s = me(),
				room = s && lobby.get(s.tableName);
			if(!room) return fail(socket, ack, "not-seated", "you are not at a table");

			let text = payload && str(payload.text, 200);
			if(!text) return fail(socket, ack, "bad-payload", "text is required");

			room.logLine(s.name + ": " + text, "chat");

			// the talk rides the file: the room's log is the room's short
			// memory, and the chat store is what outlives the restart — a room
			// born over it wears the table's last words back
			let store = lobby.deps.chat;
			if(store) {
				store.note(room.name, s.name, text);
				store.save();
			}
			done(ack, { ok: true });
		});

		socket.on("disconnect", () => {
			let s = me(),
				// the browser's trace goes with the socket: a drop that held
				// no session is the browser leaving the lobby screen, and the
				// lists lose it now — the broadcast below the session's own
				// path already carries the players alongside
				presence = lobby.forgetPresence(socket.id);
			if(!s) {
				if(presence) lobby.broadcastTables();
				return;
			}

			sessions.disconnect(s);
			let room = lobby.get(s.tableName);
			if(!room) {
				// a dangling table name — the room went away under the socket
				// (the admin's close or delete, or any future path): there is
				// no seat to grace, and the session would sit in the registry
				// forever, so it goes now
				sessions.delete(s.id);
				lobby.broadcastTables();
				return;
			}

			// a live seat just went down: an armed auto-start dies with it —
			// the start gate waits for every live socket, so the waiting table
			// stops advertising a start it cannot make. The reconnect
			// re-arms it (the join's own scheduleStart). A sitting-out seat
			// holds no start for the gate to wait on, and a seatless session
			// (a spectator) holds no seat at all: their drop must not kill the
			// countdown: no seat the gate counts changed, and nothing would
			// re-arm it — a startable table would wait forever.
			let seat = room.table.getPlayer(s.id);
			if(seat && !seat.away) room.cancelStart();

			room.sync(); // show the seat as disconnected

			// the seat's window just left: the lobby's connected players lose
			// it now, not at the grace's expiry — the registry push carries the
			// players alongside
			lobby.broadcastTables();

			// hold the seat for a grace period, then stand the player up.
			// The callback stands the seat up in the room captured here,
			// not one resolved by name at fire time: resolving by name is
			// safe only because Lobby.remove's sweep deletes every bound
			// session (and sessions.delete kills this timer), so a room
			// can only vanish from under a live grace through a future
			// path that removes a room without sweeping — and the capture
			// then stands the seat in the room it belonged to, never a
			// re-created namesake. (The invariant is mirrored at the
			// sweep in Lobby.remove.)
			let graceRoom = room;
			clearTimeout(s.graceTimer);
			s.graceTimer = setTimeout(() => {
				s.graceTimer = null;
				if(s.socketId) return; // reconnected in the meantime
				sessions.delete(s.id);
				graceRoom.standUp(s.id);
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