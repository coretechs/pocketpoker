// server/admin.js — the admin back office: password gate, live roster, bank
// edits, table and session management.
//
// The /admin page speaks a small sibling protocol over the same socket bus:
// adminLogin marks the socket, adminRoster answers with every seated player,
// and adminSetBalance edits an account's bank balance — the bank being the
// admin's one chip-editing surface, the change logged on the ledger. The
// rest of the toolkit: adminSitOut sits a seated
// player out (the seat, the chips, and the session stay), adminEndSession
// ends a held session's grace now (a held seat frees, a seatless session
// drops), adminKick takes a player off the table and the registry now (the
// stack cashes out, the session ends, the window steps back to the lobby),
// adminTables/adminStartTable/adminCloseTable manage the rooms,
// adminCreateTable opens a named table with its own blinds config (and an
// optional birth seed, riding the admin's table view alone),
// adminDeleteTable removes one seated or not — the close and the delete
// take the create line's tables down alone; the tables.json seed refuses
// (home with `home`, the rest with `default`), adminBroadcast announces into
// every table's log, adminResetAll returns every live stack to the default
// buy-in, adminSessions lists the session registry with its grace
// countdowns, adminBank reads the bank file — every account's off-table
// balance — adminLedger reads the ledger file — every admin chip change,
// newest first — adminHistory reads the settled hand history (trimmed for the
// wire), adminHistoryHand re-runs one recorded hand into its per-event steps
// for the page's viewer, adminReplayHand re-runs one recorded hand and answers
// whether the re-run reproduces it, and adminLogout signs out. Every admin chip
// change the lobby takes notes on rides the ledger either way.
// The password comes from ADMIN_PASSWORD (default "admin"); the roster and
// the table registry are pushed after mutations and polled by the page.
// Wrong passwords are throttled per address: maxFails (default 5) lock the
// address out for lockMs (default 30s), doubling with every failed round.

const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { replayHand, replaySteps } = require("./replay.js");

const DEFAULT_PASSWORD = "admin";

// the login throttle's defaults
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 30000;

// how many settled hands the admin's history view carries when the page
// does not ask for a limit of its own
const HISTORY_PAGE = 50;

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

	// push the roster, the table registry (the admin's view, seeds and all),
	// and the ledger to every signed-in admin socket
	let push = () => {
		for(let id of admins) {
			let s = io.sockets.sockets.get(id);
			if(s) {
				s.emit("adminRoster", lobby.roster());
				s.emit("adminTables", lobby.adminList());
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

		// the admin's chip edit: the bank is the one place it lands — an
		// account's off-table balance, outright. The seated stacks are the
		// run's own money; the next buy-in carries the new figure
		socket.on("adminSetBalance", gated((payload, ack) => {
			let result = lobby.setBalance(payload && payload.playerId, payload && payload.balance);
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
			done(ack, { ok: true, tables: lobby.adminList() });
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

		// the bank's view: every account's off-table balance, one plain row
		// per entry by name — the file's own figures, polled like the
		// sessions (the buy-ins and cash-outs land within a poll)
		socket.on("adminBank", gated((payload, ack) => {
			let store = lobby.deps.bank;
			done(ack, { ok: true, bank: store ? store.list() : [] });
		}));

		socket.on("adminLedger", gated((payload, ack) => {
			done(ack, { ok: true, ledger: ledgerList() });
		}));

		// the history view: the settled hands' records, newest first, trimmed
		// for the wire — the deck, the stream state, and the event stream
		// never ride it (they are the replay's fuel, not the page's copy)
		socket.on("adminHistory", gated((payload, ack) => {
			let store = lobby.deps.history,
				table = payload && typeof payload.table === "string" && payload.table.trim() ? payload.table.trim() : null;
			if(table && !lobby.get(table)) return fail(socket, ack, "not-found", "no such table");

			let limit = payload && Number.isInteger(payload.limit) && payload.limit > 0 ? payload.limit : HISTORY_PAGE,
				hands = (store ? store.historyList() : [])
					.filter(e => !table || e.table === table)
					.slice(0, limit)
					.map(e => ({
						at: e.at,
						table: e.table,
						round: e.round,
						seed: e.seed,
						players: Array.isArray(e.hands) ? e.hands.map(h => h.name) : [],
						board: e.result ? e.result.board : [],
						winners: e.result ? e.result.winners : [],
						rank: e.result ? e.result.rank : null,
						pots: e.result && Array.isArray(e.result.pots) ? e.result.pots.map(p => p.amount) : []
					}));
			done(ack, { ok: true, hands: hands });
		}));

		// the viewer's fuel: the record's hand re-run into its steps — the deal
		// first, then one snapshot per event — off the replay, so the page steps
		// through the hand street by street without a live table anywhere
		socket.on("adminHistoryHand", gated((payload, ack) => {
			let store = lobby.deps.history,
				table = payload && typeof payload.table === "string" && payload.table.trim() ? payload.table.trim() : null,
				round = payload && payload.round;
			if(!table || !Number.isInteger(round)) return fail(socket, ack, "bad-payload", "table and round are required");

			let record = store ? store.find(table, round) : null;
			if(!record) return fail(socket, ack, "not-found", "no such recorded hand");

			let steps;
			try {
				steps = replaySteps(record);
			}
			catch (e) {
				return fail(socket, ack, "bad-payload", "the recorded hand is structurally bad: " + e.message);
			}

			done(ack, {
				ok: true,
				at: record.at,
				table: record.table,
				round: record.round,
				sb: record.sb,
				bb: record.bb,
				button: record.button,
				roster: (record.roster || []).map(r => ({ id: r.id, name: r.name })),
				steps: steps,
				result: record.result || null
			});
		}));

		// the verify-replay: the record's hand re-run on a fresh table, and
		// the answer — whether board, hands, winners, and pots came back the
		// way the record settled them
		socket.on("adminReplayHand", gated((payload, ack) => {
			let store = lobby.deps.history,
				table = payload && typeof payload.table === "string" && payload.table.trim() ? payload.table.trim() : null,
				round = payload && payload.round;
			if(!table || !Number.isInteger(round)) return fail(socket, ack, "bad-payload", "table and round are required");

			let record = store ? store.find(table, round) : null;
			if(!record) return fail(socket, ack, "not-found", "no such recorded hand");

			let replay;
			try {
				replay = replayHand(record);
			}
			catch (e) {
				return fail(socket, ack, "bad-payload", "the recorded hand is structurally bad: " + e.message);
			}

			let result = record.result || {},
				match = isDeepStrictEqual(replay.board, result.board) &&
					isDeepStrictEqual(replay.hands, (record.hands || []).map(h => h.hand)) &&
					isDeepStrictEqual(replay.winners, result.winners) &&
					isDeepStrictEqual(replay.pots, result.pots);
			done(ack, { ok: true, match: match, board: replay.board, winners: replay.winners, pots: replay.pots });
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