// server/admin.js — the admin back office: password gate, live roster, chip
// overrides, table and session management.
//
// The /admin page speaks a small sibling protocol over the same socket bus:
// adminLogin marks the socket, adminRoster answers with every seated player,
// and adminSetChips overrides a stack — logged on the ledger, and synced to
// the table in real time. The rest of the toolkit: adminSitOut sits a seated
// player out (the seat, the chips, and the session stay), adminEndSession
// ends a held session's grace now (a held seat frees, a seatless session
// drops), adminKick takes a player off the table and the registry now (the
// stack cashes out, the session ends, the window steps back to the lobby),
// adminTables/adminStartTable/adminCloseTable manage the rooms,
// adminCreateTable opens a named table with its own blinds config,
// adminDeleteTable removes one seated or not, adminBroadcast announces into
// every table's log, adminResetAll returns every live stack to the default
// buy-in, adminSessions lists the session registry with its grace
// countdowns, adminLedger reads the ledger file — every admin chip change,
// newest first — and adminLogout signs out. Every admin chip change the
// lobby takes notes on rides the ledger either way.
// The password comes from ADMIN_PASSWORD (default "admin"); the roster and
// the table registry are pushed after mutations and polled by the page.
// Wrong passwords are throttled per address: maxFails (default 5) lock the
// address out for lockMs (default 30s), doubling with every failed round.

const crypto = require("node:crypto");

const DEFAULT_PASSWORD = "admin";

// the login throttle's defaults
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 30000;

// constant-time compare: the length check keeps timingSafeEqual happy.
// Shared with the game side — the locked table's join gate rides it too.
function samePassword (a, b) {
	let ba = Buffer.from(a), bb = Buffer.from(b);
	return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// the ack is the failure's only channel, as on the game side: the admin
// page's report() logs the ack's message, so the "error" event's copy is
// dropped — every failure used to land twice
function fail (socket, ack, code, message) {
	if(typeof ack === "function") ack({ ok: false, code: code, message: message });
}

function done (ack, data) {
	if(typeof ack === "function") ack(data);
}

function wireAdmin (io, lobby, sessions, password, throttle) {
	password = password || DEFAULT_PASSWORD;

	let maxFails = (throttle && throttle.maxFails) || LOGIN_MAX_FAILS,
		lockMs = (throttle && throttle.lockMs) || LOGIN_LOCK_MS;

	// the sockets that signed in with the right password
	let admins = new Set();

	// wrong-password memory, keyed by address: the consecutive fails, and the
	// deadline of the lockout they earned. A success clears the entry; the
	// fails survive a disconnect — reconnecting from the same address keeps
	// the streak, which is the point of the throttle
	let lockouts = new Map();

	let addressOf = socket => socket.handshake.address || socket.id;

	let noteFail = address => {
		let info = lockouts.get(address) || { fails: 0, lockedUntil: 0 };
		info.fails++;
		// the lockout doubles with every failed round of maxFails
		if(info.fails >= maxFails) info.lockedUntil = Date.now() + lockMs * 2 ** (Math.ceil(info.fails / maxFails) - 1);
		lockouts.set(address, info);
	};

	// the ledger view: every admin chip change the file holds, newest first
	let ledgerList = () => {
		let store = lobby.deps.ledger;
		return store ? store.ledgerList() : [];
	};

	// push the roster, the table registry, and the ledger to every signed-in
	// admin socket
	let push = () => {
		for(let id of admins) {
			let s = io.sockets.sockets.get(id);
			if(s) {
				s.emit("adminRoster", lobby.roster());
				s.emit("adminTables", lobby.list());
				s.emit("adminLedger", ledgerList());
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
			let address = addressOf(socket),
				info = lockouts.get(address);

			// locked out: the deadline answers before the password is read,
			// so even the right one waits
			if(info && info.lockedUntil > Date.now()) {
				let secs = Math.ceil((info.lockedUntil - Date.now()) / 1000);
				return fail(socket, ack, "locked", "too many failed attempts — try again in " + secs + "s");
			}

			if(payload && typeof payload.password === "string" && samePassword(payload.password, password)) {
				admins.add(socket.id);
				lockouts.delete(address);
				done(ack, { ok: true, players: lobby.roster() });
			}
			else {
				noteFail(address);
				fail(socket, ack, "bad-password", "wrong password");
			}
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

		socket.on("adminSitOut", gated((payload, ack) => {
			let result = lobby.sitOut(payload && payload.playerId);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminEndSession", gated((payload, ack) => {
			let result = lobby.endSession(payload && payload.playerId);
			if(result.ok) push();
			done(ack, result);
		}));

		// the admin's kick: the player goes now — a seat stands (the stack
		// cashes out), the session ends, and the window is pushed "kicked"
		// and steps back to the lobby. A seatless session (a watcher) is
		// simply detached
		socket.on("adminKick", gated((payload, ack) => {
			let result = lobby.kick(payload && payload.playerId);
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

		// the admin's create: a named table with its own blinds config —
		// smallBlind/bigBlind, a levels schedule, and an escalation trigger.
		// The lobby validates and refuses a name that already exists.
		socket.on("adminCreateTable", gated((payload, ack) => {
			let result = lobby.createTable(payload && payload.name, payload);
			if(result.ok) push();
			done(ack, result);
		}));

		// the admin's delete: the table goes with its players seated — the
		// sweep steps their windows back to the lobby
		socket.on("adminDeleteTable", gated((payload, ack) => {
			let result = lobby.deleteTable(payload && payload.name);
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("adminBroadcast", gated((payload, ack) => {
			done(ack, lobby.broadcast(payload && payload.text));
		}));

		socket.on("adminSessions", gated((payload, ack) => {
			done(ack, { ok: true, sessions: sessionList() });
		}));

		socket.on("adminLedger", gated((payload, ack) => {
			done(ack, { ok: true, ledger: ledgerList() });
		}));

		// the admin's reset-all: every live stack goes back to the default
		// buy-in — seated players reset, the walk riding the ledger — while
		// the tables, the sessions, and the play in them live on
		socket.on("adminResetAll", gated((payload, ack) => {
			let result = lobby.resetAll();
			if(result.ok) push();
			done(ack, result);
		}));

		socket.on("disconnect", () => admins.delete(socket.id));
	});

	return { push: push };
}

module.exports = { wireAdmin: wireAdmin, DEFAULT_PASSWORD: DEFAULT_PASSWORD, samePassword: samePassword };