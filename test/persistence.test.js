// test/persistence.test.js — the ledger and the hand history across restarts.
//
// Real sockets against booted servers sharing one ledger.json (and its
// history.json beside it): the admin's chip changes survive a restart, a
// settled hand's record does too and replays off the reloaded file, the
// game's own chips never reach the disk (every join a fresh buy-in), and a
// corrupted file falls back gracefully.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { io: connect } = require("socket.io-client");
const { start } = require("../server/server.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-ledger-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "ledger.json");
}

// the harness's constant PIN: every join rides it
const PIN = "1234";

async function boot (ledgerPath, options) {
	return start({
		port: 0,
		ledgerPath: ledgerPath,
		historyPath: path.join(path.dirname(ledgerPath), "history.json"),
		pinsPath: path.join(path.dirname(ledgerPath), "pins.json"),
		adminPassword: "s3cret",
		options: Object.assign({ turnMs: 5000, startMs: 5000, resultMs: 120, graceMs: 30000 }, options)
	});
}

function makePlayer (srv, id, name) {
	let socket = connect("http://localhost:" + srv.port, { transports: [ "websocket" ], forceNew: true }),
		w = { socket: socket, id: id, name: name, states: [], events: [], errors: [], waiters: [] };

	socket.on("state", s => {
		w.states.push(s);
		for(let fn of [ ...w.waiters ]) fn();
	});
	socket.on("event", e => w.events.push(e));
	socket.on("error", e => w.errors.push(e));

	w.latest = () => w.states[w.states.length - 1];

	w.until = (pred, what, timeout = 3000) => new Promise((resolve, reject) => {
		let finish = () => {
			let s = w.latest();
			if(s && pred(s)) {
				clearTimeout(timer);
				w.waiters = w.waiters.filter(x => x !== finish);
				resolve(s);
			}
		};
		let timer = setTimeout(() => {
			w.waiters = w.waiters.filter(x => x !== finish);
			reject(new Error("timeout waiting for " + what + "; latest: " +
				(w.latest() ? w.latest().status : "none") + "; log: " + w.events.map(e => e.text).join(" | ")));
		}, timeout);
		w.waiters.push(finish);
		finish();
	});

	w.emit = (msg, payload) => new Promise(resolve => {
		w.socket.emit(msg, payload, ack => resolve(ack));
	});

	w.join = () => w.emit("join", { playerId: w.id, name: w.name, pin: PIN });
	w.seated = () => w.until(s => s.status === "waiting" && s.you && s.you.seat >= 0, name + " seated");

	// the admin page's socket, signed in: it never joins a table
	w.signIn = () => w.emit("adminLogin", { password: "s3cret" });

	return w;
}

// join the given player ids and wait until every one of them has a seated state
async function joinPlayers (srv, ids) {
	let players = [];
	for(let [ i, id ] of ids.entries()) {
		let p = makePlayer(srv, id, "Player" + i);
		let ack = await p.join();
		assert.equal(ack.ok, true, p.name + " joins: " + JSON.stringify(ack));
		await p.seated();
		players.push(p);
	}
	return players;
}

function findPlayer (players, id) {
	return players.find(p => p.id === id);
}

// all-call/check drive: steps the current actor through until the hand ends
async function driveToHandOver (players, limit = 80) {
	for(let i = 0; i < limit; i++) {
		let s = players[0].latest();
		if(!s || s.status !== "inhand") break;

		let actor = findPlayer(players, s.turn);
		if(!actor) break;

		let as = await actor.until(st => st.status === "inhand" && st.turn === actor.id && st.you && st.you.legal,
			"legal actions for " + actor.name).catch(() => null);
		if(!as || as.status !== "inhand" || as.turn !== actor.id) continue;

		let ack = await actor.emit("action", { type: as.you.legal.check ? "check" : "call" });
		assert.equal(ack && ack.ok, true, actor.name + " acted: " + JSON.stringify(ack));
	}
	return players[0].until(s => s.status !== "inhand", "hand to end").catch(() => players[0].latest());
}

async function shutdown (srv, players) {
	for(let p of players || []) p.socket.disconnect();
	await srv.close();
}
// ---------------------------------------------------------------- tests

test("persistence: an admin override rides the ledger across a restart", async t => {
	let ledgerPath = tempFile(t);
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, [ "p0", "p1" ]);
	let admin = makePlayer(srv1, "adm", "Adm");
	t.after(() => admin.socket.disconnect());

	assert.equal(fs.existsSync(ledgerPath), false, "the joins alone write nothing");

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetChips", { playerId: "p0", chips: 2500 });
	assert.equal(ack.ok, true);

	// the change is on disk the moment the admin makes it, named and walked
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [ [ "p0", "House Table", "Player0", 1000, 2500 ] ]);

	await shutdown(srv1, [ p0, p1, admin ]);

	// a fresh server on the same file: the ledger is the history it was
	let srv2 = await boot(ledgerPath);
	let admin2 = makePlayer(srv2, "adm", "Adm");
	t.after(() => shutdown(srv2, [ admin2 ]));
	ack = await admin2.signIn();
	assert.equal(ack.ok, true);
	ack = await admin2.emit("adminLedger", {});
	assert.deepEqual(ack.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [ [ "p0", "House Table", "Player0", 1000, 2500 ] ],
		"the note survives the restart");
});

test("persistence: a settled hand's record rides the history across a restart", async t => {
	let ledgerPath = tempFile(t);
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, [ "p0", "p1" ]);

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");
	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");

	// the settle is on disk already — the history is written as the hand ends
	let historyPath = path.join(path.dirname(ledgerPath), "history.json");
	let file = JSON.parse(fs.readFileSync(historyPath, "utf8"));
	assert.equal(file.history.length, 1, "the settled hand is recorded");

	await shutdown(srv1, [ p0, p1 ]);

	// a fresh server on the same files: the record reads back whole, and the
	// replay runs off the reloaded fuel — deck, stream state, and events
	let srv2 = await boot(ledgerPath);
	let admin = makePlayer(srv2, "adm", "Adm");
	t.after(() => shutdown(srv2, [ admin ]));
	ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminHistory", {});
	assert.equal(ack.ok, true);
	assert.equal(ack.hands.length, 1, "the hand survives the restart");
	assert.equal(ack.hands[0].table, "House Table");
	assert.equal(ack.hands[0].round, 1);
	ack = await admin.emit("adminReplayHand", { table: "House Table", round: 1 });
	assert.equal(ack.ok, true);
	assert.equal(ack.match, true, "the record replays true off the reloaded file");
});

test("persistence: the game's own chips write nothing; a rejoin rebuys", async t => {
	let ledgerPath = tempFile(t);
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, [ "p0", "p1" ]);

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 2000, "chips conserved");
	assert.equal(fs.existsSync(ledgerPath), false, "a settled hand notes nothing on the ledger");

	await shutdown(srv1, [ p0, p1 ]);

	// a fresh server on the same (never-written) file: the players rejoin at
	// the default buy-in — the stacks live in the run, not in a file
	let srv2 = await boot(ledgerPath);
	let re = await joinPlayers(srv2, [ "p0", "p1" ]);
	t.after(() => shutdown(srv2, re));
	s = re[0].latest();
	for(let p of s.players) {
		assert.equal(p.chips, 1000, p.name + " rebuys at the default");
	}
});

test("persistence: a corrupt file boots empty and the next admin change rewrites it", async t => {
	let ledgerPath = tempFile(t);
	fs.writeFileSync(ledgerPath, "{ broken json !!!");

	let srv = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv, [ "p0", "p1" ]);
	let admin = makePlayer(srv, "adm", "Adm");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let s = p0.latest();
	assert.deepEqual(s.players.map(p => p.chips), [ 1000, 1000 ], "a corrupt file falls back to fresh stacks");

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetChips", { playerId: "p0", chips: 1200 });
	assert.equal(ack.ok, true);

	// the history the file lost is gone; the note from here rides a clean file
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.from, e.to ]), [ [ "p0", 1000, 1200 ] ],
		"the rewrite carries the new note alone");

	ack = await admin.emit("adminLedger", {});
	assert.equal(ack.ledger.length, 1, "the ledger reads back");
});

test("persistence: the flush lands by rename, leaving no side file behind", async t => {
	let ledgerPath = tempFile(t);
	let srv = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv, [ "p0", "p1" ]);
	let admin = makePlayer(srv, "adm", "Adm");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetChips", { playerId: "p0", chips: 2500 });
	assert.equal(ack.ok, true);

	// the note's flush reaches the path by rename: a crash mid-write costs
	// the flush, not the file — the content lands whole, and the side file
	// never lingers
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.to ]), [ [ "p0", 2500 ] ],
		"the note is on disk, whole");
	assert.equal(fs.existsSync(ledgerPath + ".tmp"), false,
		"the side file renamed into place, nothing left behind");
});

test("persistence: a claimed name's pin survives a restart", async t => {
	let ledgerPath = tempFile(t);
	let srv1 = await boot(ledgerPath);
	let [ p0 ] = await joinPlayers(srv1, [ "p0" ]);   // Player0 claimed with the harness PIN

	await shutdown(srv1, [ p0 ]);

	// a fresh server on the same files: the registry stands
	let srv2 = await boot(ledgerPath);
	let admin = makePlayer(srv2, "adm", "Adm"),
		stranger = makePlayer(srv2, "x1", "Player0"),
		owner = makePlayer(srv2, "x2", "Player0");
	t.after(() => shutdown(srv2, [ admin, stranger, owner ]));

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);

	// a stranger under the claimed name is refused across the restart —
	// wrong pin, and pinless alike
	ack = await stranger.emit("join", { playerId: "x1", name: "Player0", pin: "9999" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "bad-pin", "the claim stands across the restart");
	ack = await stranger.emit("join", { playerId: "x1", name: "Player0" });
	assert.equal(ack.code, "pin-required");

	// the owner's proof answers, and the seat re-buys as always
	ack = await owner.emit("join", { playerId: "x2", name: "Player0", pin: PIN });
	assert.equal(ack.ok, true, "the owner's proof answers");
	await owner.seated();
	assert.equal(owner.latest().players.find(p => p.id === "x2").chips, 1000, "the rejoin rebuys at the default");
});