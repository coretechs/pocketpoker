// test/persistence.test.js — the ledger, the hand history, the bank, and the
// tables' talk across restarts.
//
// Real sockets against booted servers sharing one ledger.json (and its
// history.json, bank.json, and chat.json beside it): the admin's chip changes
// survive a restart, a settled hand's record does too and replays off the
// reloaded file, the bank carries the players' balances across a restart (the
// close cashing the seated out), a table's last words ride into the room born
// over the store, and a corrupted file falls back gracefully.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { io: connect } = require("socket.io-client");
const { start } = require("../server/server.js");

// the account id's formula, implemented here in the test's own crypto: the
// sha256 hex of the NUL-separated pair (the protocol suite's independent
// implementation — the id pins here check the server's answers against it)
const accountId = (name, password) => crypto.createHash("sha256").update(name + "\u0000" + password).digest("hex");

const sleep = ms => new Promise(r => setTimeout(r, ms));

// one directory for the whole suite, each test's files in their own subdir:
// the cleanup rides a module-level after hook, so it lands after every
// test's own shutdown hooks — a per-test rmSync would run first (hooks run
// in registration order) and close()'s bank flush would find the directory
// gone. The subdirs keep the derived siblings (bank.json, history.json, chat.json)
// per test, as the old per-test directories did.
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-ledger-"));
let bootCount = 0;
test.after(() => fs.rmSync(runDir, { recursive: true, force: true }));

function tempFile () {
	let dir = path.join(runDir, "run-" + (++bootCount));
	fs.mkdirSync(dir, { recursive: true });
	return path.join(dir, "ledger.json");
}

// the harness's constant password: every join rides it, so a shared name
// across the suite's restarts is the same account, not another one — the
// id test below rides its own
const PW = "hunter2";

async function boot (ledgerPath, options) {
	return start({
		port: 0,
		ledgerPath: ledgerPath,
		historyPath: path.join(path.dirname(ledgerPath), "history.json"),
		bankPath: path.join(path.dirname(ledgerPath), "bank.json"),
		chatPath: path.join(path.dirname(ledgerPath), "chat.json"),
		adminPassword: "s3cret",
		options: Object.assign({ turnMs: 5000, startMs: 5000, resultMs: 120, graceMs: 30000 }, options)
	});
}

function makePlayer (srv, name, password = PW) {
	let socket = connect("http://localhost:" + srv.port, { transports: [ "websocket" ], forceNew: true }),
		w = { socket: socket, id: accountId(name, password), name: name, password: password, states: [], events: [], errors: [], waiters: [] };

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

	w.join = () => w.emit("join", { name: w.name, accountPassword: w.password });
	w.seated = () => w.until(s => s.status === "waiting" && s.you && s.you.seat >= 0, name + " seated");

	// the admin page's socket, signed in: it never joins a table
	w.signIn = () => w.emit("adminLogin", { password: "s3cret" });

	return w;
}

// join count players (Player0, Player1, …, the harness pair) and wait until
// every one of them has a seated state
async function joinPlayers (srv, count) {
	let players = [];
	for(let i = 0; i < count; i++) {
		let p = makePlayer(srv, "Player" + i);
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

test("persistence: the admin's bank edit rides the ledger across a restart", async t => {
	let ledgerPath = tempFile();
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, 2);
	let admin = makePlayer(srv1, "Adm");
	t.after(() => admin.socket.disconnect());

	assert.equal(fs.existsSync(ledgerPath), false, "the joins alone write nothing");

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 2500 });
	assert.equal(ack.ok, true);

	// the change is on disk the moment the admin makes it, named and walked —
	// the seat's buy-in emptied the entry, and the edit tabled the bank itself
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [ [ p0.id, "bank", "Player0", 0, 2500 ] ]);

	await shutdown(srv1, [ p0, p1, admin ]);

	// a fresh server on the same file: the ledger is the history it was
	let srv2 = await boot(ledgerPath);
	let admin2 = makePlayer(srv2, "Adm");
	t.after(() => shutdown(srv2, [ admin2 ]));
	ack = await admin2.signIn();
	assert.equal(ack.ok, true);
	ack = await admin2.emit("adminLedger", {});
	assert.deepEqual(ack.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [ [ p0.id, "bank", "Player0", 0, 2500 ] ],
		"the note survives the restart");
});

test("persistence: a settled hand's record rides the history across a restart", async t => {
	let ledgerPath = tempFile();
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, 2);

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
	let admin = makePlayer(srv2, "Adm");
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

test("persistence: the bank rides the stacks across a restart — the close cashes the seated out", async t => {
	let ledgerPath = tempFile();
	let bankPath = path.join(path.dirname(ledgerPath), "bank.json");
	let srv1 = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv1, 2);

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");
	let w0 = s.players.find(p => p.id === p0.id).chips,
		w1 = s.players.find(p => p.id === p1.id).chips;
	assert.equal(w0 + w1, 2000, "chips conserved");
	assert.equal(fs.existsSync(ledgerPath), false, "the game's own movements note nothing on the ledger");

	await shutdown(srv1, [ p0, p1 ]);

	// the close cashed the seated stacks out on the way down: the bank file
	// carries each player's settle stack
	let file = JSON.parse(fs.readFileSync(bankPath, "utf8"));
	assert.equal(file.bank[p0.id].balance, w0, "the close cashed p0's stack out to the bank");
	assert.equal(file.bank[p1.id].balance, w1, "and p1's too");

	// a fresh server on the same files: the players rejoin from their
	// balances — the seat opens at min(balance, the default buy-in)
	let srv2 = await boot(ledgerPath);
	let re = await joinPlayers(srv2, 2);
	t.after(() => shutdown(srv2, re));
	s = re[0].latest();
	assert.equal(s.players.find(p => p.id === re[0].id).chips, Math.min(w0, 1000), "p0 reseats from the bank at the buy-in");
	assert.equal(s.players.find(p => p.id === re[1].id).chips, Math.min(w1, 1000), "and p1 too");
});

test("persistence: a corrupt file boots empty and the next admin change rewrites it", async t => {
	let ledgerPath = tempFile();
	fs.writeFileSync(ledgerPath, "{ broken json !!!");

	let srv = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv, 2);
	let admin = makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let s = p0.latest();
	assert.deepEqual(s.players.map(p => p.chips), [ 1000, 1000 ], "a corrupt file falls back to fresh stacks");

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 1200 });
	assert.equal(ack.ok, true);

	// the history the file lost is gone; the note from here rides a clean file
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.from, e.to ]), [ [ p0.id, 0, 1200 ] ],
		"the rewrite carries the new note alone");

	ack = await admin.emit("adminLedger", {});
	assert.equal(ack.ledger.length, 1, "the ledger reads back");
});

test("persistence: the flush lands by rename, leaving no side file behind", async t => {
	let ledgerPath = tempFile();
	let srv = await boot(ledgerPath);
	let [p0, p1] = await joinPlayers(srv, 2);
	let admin = makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 2500 });
	assert.equal(ack.ok, true);

	// the note's flush reaches the path by rename: a crash mid-write costs
	// the flush, not the file — the content lands whole, and the side file
	// never lingers
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.to ]), [ [ p0.id, 2500 ] ],
		"the note is on disk, whole");
	assert.equal(fs.existsSync(ledgerPath + ".tmp"), false,
		"the side file renamed into place, nothing left behind");
});

test("persistence: the pair re-derives the id across a restart — the bank follows it, and another password is another account", async t => {
	let ledgerPath = tempFile();
	let bankPath = path.join(path.dirname(ledgerPath), "bank.json");
	let srv1 = await boot(ledgerPath);
	let [ p0 ] = await joinPlayers(srv1, 1);   // Player0 rides the harness pair
	let admin = makePlayer(srv1, "Adm");
	t.after(() => shutdown(srv1, [ p0, admin ]));

	// the bank's figure by the admin's hand: the seat cashes out first, and
	// the edit sets the emptied entry outright
	let ack = await p0.emit("leave", {});
	assert.equal(ack.bank, 1000, "the untouched buy-in cashes out");
	ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 250 });
	assert.equal(ack.ok, true);
	assert.equal(JSON.parse(fs.readFileSync(bankPath, "utf8")).bank[p0.id].balance, 250, "and the file");

	await shutdown(srv1, [ p0, admin ]);

	// a fresh server on the same files: nothing about the pair is stored —
	// the id re-derives from it on every join and every browse
	let srv2 = await boot(ledgerPath);
	let owner = makePlayer(srv2, "Player0"),
		stranger = makePlayer(srv2, "Player0", "pw2");
	t.after(() => shutdown(srv2, [ owner, stranger ]));

	// the owner's pair re-derives the same id, and the bank re-seats from it
	ack = await owner.emit("listTables", { name: "Player0", accountPassword: PW });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, p0.id, "the pair re-derives the same id across the restart");
	assert.equal(ack.bank, 250, "the banked figure follows the id");
	ack = await owner.join();
	assert.equal(ack.ok, true);
	await owner.seated();
	assert.equal(owner.latest().players.find(p => p.id === owner.id).chips, 250, "the seat opened at the cashed-out 250");

	// a different password under the same name is a different account: a
	// fresh grant, and the name guard — across pairs — still refuses the
	// second one wherever the name sits
	ack = await stranger.emit("listTables", { name: "Player0", accountPassword: "pw2" });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Player0", "pw2"), "the other password derives the other id");
	assert.equal(ack.bank, 1000, "the other account's grant is fresh");
	ack = await stranger.join();
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "name-taken", "the seated name refuses the other account");
});

test("persistence: the bank's balances ride the file across a restart", async t => {
	let ledgerPath = tempFile(t);
	let bankPath = path.join(path.dirname(ledgerPath), "bank.json");
	let srv1 = await boot(ledgerPath);
	let [ p0 ] = await joinPlayers(srv1, 1);
	let admin = makePlayer(srv1, "Adm");
	t.after(() => shutdown(srv1, [ p0, admin ]));

	// the join's buy-in emptied the fresh grant, on disk the moment it landed
	let file = JSON.parse(fs.readFileSync(bankPath, "utf8"));
	assert.equal(file.bank[p0.id].balance, 0, "the seat's buy-in rides the file");

	// the leave, then the admin's hand on the balance: the seat cashes its
	// buy-in out, and the edit sets the entry outright
	let ack = await p0.emit("leave", {});
	assert.equal(ack.bank, 1000, "the leave's cash-out rides the ack");
	ack = await admin.signIn();
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 250 });
	assert.equal(ack.ok, true);
	assert.equal(JSON.parse(fs.readFileSync(bankPath, "utf8")).bank[p0.id].balance, 250, "and the file");

	await shutdown(srv1, [ p0, admin ]);

	// a fresh server on the same file: the balance is the money it was, and
	// the rejoin seats from it — the partial, as the bank's own rule
	let srv2 = await boot(ledgerPath);
	let back = makePlayer(srv2, "Player0");
	t.after(() => shutdown(srv2, [ back ]));
	ack = await back.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the partial buy-in emptied the bank");
	await back.seated();
	assert.equal(back.latest().players.find(p => p.id === back.id).chips, 250, "the seat opened at the cashed-out 250");
});

test("persistence: a corrupted bank file starts empty, and the grants re-make it", async t => {
	let ledgerPath = tempFile(t);
	let bankPath = path.join(path.dirname(ledgerPath), "bank.json");
	fs.writeFileSync(bankPath, "{ broken json !!!");

	let srv = await boot(ledgerPath);
	let p0 = makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0 ]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the grant opened at the buy-in and the seat took it");
	await p0.seated();
	assert.equal(p0.latest().players.find(p => p.id === p0.id).chips, 1000, "the seat opened at the full buy-in");

	let file = JSON.parse(fs.readFileSync(bankPath, "utf8"));
	assert.equal(file.bank[p0.id].balance, 0, "the join's flush rewrote the file");
});

test("persistence: the tables' talk rides the chat file across a restart", async t => {
	let ledgerPath = tempFile();
	let chatPath = path.join(path.dirname(ledgerPath), "chat.json");
	let srv1 = await boot(ledgerPath);
	let [ p0, p1 ] = await joinPlayers(srv1, 2);

	let ack = await p0.emit("chat", { text: "gl hf" });
	assert.equal(ack.ok, true);
	let line = null;
	for(let i = 0; i < 50 && !line; i++) {
		line = p1.events.find(e => e.kind === "chat" && e.text === "Player0: gl hf");
		if(!line) await sleep(10);
	}
	assert.ok(line, "the word reaches the table");

	// the talk is on disk the moment it is said, keyed by its table
	let file = JSON.parse(fs.readFileSync(chatPath, "utf8"));
	assert.deepEqual(file.chat["House Table"].map(m => [ m.name, m.text ]), [ [ "Player0", "gl hf" ] ]);

	await shutdown(srv1, [ p0, p1 ]);

	// a fresh server on the same files: the room born over the store wears
	// the table's last words into the log's head
	let srv2 = await boot(ledgerPath);
	let re = await joinPlayers(srv2, 2);
	t.after(() => shutdown(srv2, re));
	let s = re[0].latest();
	assert.ok(s.log.some(l => l.kind === "chat" && l.text === "Player0: gl hf"),
		"the persisted talk rests in the new room's log");
});

test("persistence: a corrupted chat file leaves the room silent, and the next word rewrites it", async t => {
	let ledgerPath = tempFile();
	let chatPath = path.join(path.dirname(ledgerPath), "chat.json");
	fs.writeFileSync(chatPath, "{ broken json !!!");

	let srv = await boot(ledgerPath);
	let [ p0 ] = await joinPlayers(srv, 1);
	t.after(() => shutdown(srv, [ p0 ]));

	let s = p0.latest();
	assert.ok(!s.log.some(l => l.kind === "chat"), "the corruption falls back to a silent room");

	let ack = await p0.emit("chat", { text: "hello again" });
	assert.equal(ack.ok, true);
	let file = JSON.parse(fs.readFileSync(chatPath, "utf8"));
	assert.deepEqual(file.chat["House Table"].map(m => m.text), [ "hello again" ],
		"the rewrite carries the new word alone");
});
