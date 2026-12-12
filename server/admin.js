// server/admin.js — the admin back office: password gate, live roster, chip
// overrides, table and session management.
//
// The /admin page speaks a small sibling protocol over the same socket bus:
// adminLogin marks the socket, adminRoster answers with every seated player,
// and adminSetChips overrides a stack — persisted, logged, and synced to the
// table in real time. The rest of the toolkit: adminStand stands (or drops)
// a player, adminTables/adminStartTable/adminCloseTable manage the rooms,
// adminBroadcast announces into every table's log, adminSessions lists the
// session registry with its grace countdowns, and adminLogout signs out.
// The password comes from ADMIN_PASSWORD (default "admin"); the roster and
// the table registry are pushed after mutations and polled by the page.

const crypto = require("node:crypto");

const DEFAULT_PASSWORD = "admin";

// constant-time compare: the length check keeps timingSafeEqual happy
function samePassword (a, b) {
	let ba = Buffer.from(a), bb = Buffer.from(b);
	return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function fail (socket, ack, code, message) {
	socket.emit("error", { code: code, message: message });
	if(typeof ack === "function") ack({ ok: false, code: code, message: message });
}

function done (ack, data) {
	if(typeof ack === "function") ack(data);
}

function wireAdmin (io, lobby, sessions, password) {
	password = password || DEFAULT_PASSWORD;

	// the sockets that signed in with the right password
	let admins = new Set();

	// push the roster and the table registry to every signed-in admin socket
	let push = () => {
		for(let id of admins) {
			let s = io.sockets.sockets.get(id);
			if(s) {
				s.emit("adminRoster", lobby.roster());
				s.emit("adminTables", lobby.list());
			}
		}
	};

	// the sessions view: every bound session, with the grace deadline of a
	// disconnected seat as a remaining-milliseconds countdown
	let sessionList = () => sessions.list().map(s => ({
		id: s.id,
		name: s.name,
		type: s.type,
		table: s.tableName,
		connected: !!s.socketId,
		graceLeftMs: s.graceEndsAt ? Math.max(0, s.graceEndsAt - Date.now()) : null
	}));

	io.on("connection", socket => {
		// the gate: every admin message checks the signed-in set before it runs
		let gated = fn => (payload, ack) => {
			if(!admins.has(socket.id)) return fail(socket, ack, "not-admin", "this socket has not signed in");
			fn(payload, ack);
		};

		socket.on("adminLogin", (payload, ack) => {
			if(payload && typeof payload.password === "string" && samePassword(payload.password, password)) {
				admins.add(socket.id);
				done(ack, { ok: true, players: lobby.roster() });
			}
			else fail(socket, ack, "bad-password", "wrong password");
		});

		socket.on("adminLogout", (payload, ack) => {
			admins.delete(socket.id);
			done(ack, { ok: true });
		});

		socket.on("adminRoster", gated((payload, ack) => {
			done(ack, { ok: true, players: lobby.roster() });
		}));

		socket.on("adminSetChips", gated((payload, ack) => {
			let result = lobby.setChips(payload && payload.playerId, payload && payload.chips);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminStand", gated((payload, ack) => {
			let result = lobby.stand(payload && payload.playerId);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminTables", gated((payload, ack) => {
			done(ack, { ok: true, tables: lobby.list() });
		}));

		socket.on("adminStartTable", gated((payload, ack) => {
			let result = lobby.startTable(payload && payload.name);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminCloseTable", gated((payload, ack) => {
			let result = lobby.closeTable(payload && payload.name);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminBroadcast", gated((payload, ack) => {
			done(ack, lobby.broadcast(payload && payload.text));
		}));

		socket.on("adminSessions", gated((payload, ack) => {
			done(ack, { ok: true, sessions: sessionList() });
		}));

		socket.on("disconnect", () => admins.delete(socket.id));
	});

	return { push: push };
}

module.exports = { wireAdmin: wireAdmin, DEFAULT_PASSWORD: DEFAULT_PASSWORD };