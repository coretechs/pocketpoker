// server/admin.js — the admin back office: password gate, live roster, chip
// overrides.
//
// The /admin page speaks a small sibling protocol over the same socket bus:
// adminLogin marks the socket, adminRoster answers with every seated player,
// and adminSetChips overrides a stack — persisted, logged, and synced to the
// table in real time. The password comes from ADMIN_PASSWORD (default
// "admin"); the roster is pushed after overrides and polled by the page.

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

function wireAdmin (io, lobby, password) {
	password = password || DEFAULT_PASSWORD;

	// the sockets that signed in with the right password
	let admins = new Set();

	// push the roster to every signed-in admin socket
	let push = () => {
		for(let id of admins) {
			let s = io.sockets.sockets.get(id);
			if(s) s.emit("adminRoster", lobby.roster());
		}
	};

	io.on("connection", socket => {
		socket.on("adminLogin", (payload, ack) => {
			if(payload && typeof payload.password === "string" && samePassword(payload.password, password)) {
				admins.add(socket.id);
				done(ack, { ok: true, players: lobby.roster() });
			}
			else fail(socket, ack, "bad-password", "wrong password");
		});

		socket.on("adminRoster", (payload, ack) => {
			if(!admins.has(socket.id)) return fail(socket, ack, "not-admin", "this socket has not signed in");
			done(ack, { ok: true, players: lobby.roster() });
		});

		socket.on("adminSetChips", (payload, ack) => {
			if(!admins.has(socket.id)) return fail(socket, ack, "not-admin", "this socket has not signed in");

			let result = lobby.setChips(payload && payload.playerId, payload && payload.chips);
			if(result.ok) push();
			done(ack, result);
		});

		socket.on("disconnect", () => admins.delete(socket.id));
	});

	return { push: push };
}

module.exports = { wireAdmin: wireAdmin, DEFAULT_PASSWORD: DEFAULT_PASSWORD };