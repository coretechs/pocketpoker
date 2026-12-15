// test/protocol.test.js — server integration: real sockets, real rooms.
//
// Fake clients drive protocol v1 against a booted server: join/state sync,
// authorization, auto-start, turn timers, reconnect, mid-hand leaves, and
// the disconnect grace period.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { io: connect } = require("socket.io-client");
const { start } = require("../server/server.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

// the harness's constant password: every join rides it, so a shared name
// across tables within one test is the same account, not a clash — the pair
// tests below ride their own
const PW = "hunter2";

// the account id's formula, implemented here in the test's own crypto: the
// sha256 hex of the NUL-separated pair. The pair pin checks the server's ack
// against it, so the formula itself is pinned, not trusted
const accountId = (name, password) => crypto.createHash("sha256").update(name + "\u0000" + password).digest("hex");

// every boot gets its own ledger, history, bank, and chat file, so each test
// starts from an empty history, an empty bank, and an empty chat instead of
// inheriting what an earlier test noted
const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-protocol-"));
let bootCount = 0;
test.after(() => fs.rmSync(ledgerDir, { recursive: true, force: true }));

async function boot (options, ledgerPath, adminPassword, adminThrottle, historyPath, tablesPath) {
	let n = ++bootCount;
	return start({
		port: 0,
		ledgerPath: ledgerPath || path.join(ledgerDir, "ledger-" + n + ".json"),
		historyPath: historyPath || path.join(ledgerDir, "history-" + n + ".json"),
		bankPath: path.join(ledgerDir, "bank-" + n + ".json"),
		chatPath: path.join(ledgerDir, "chat-" + n + ".json"),
		tablesPath: tablesPath,
		adminPassword: adminPassword,
		adminThrottle: adminThrottle,
		options: Object.assign({ turnMs: 2000, startMs: 60, resultMs: 120, graceMs: 30000 }, options)
	});
}

function makePlayer (srv, name, password = PW) {
	let socket = connect("http://localhost:" + srv.port, { transports: [ "websocket" ], forceNew: true }),
		w = { socket: socket, id: accountId(name, password), name: name, password: password, states: [], tables: [], players: [], events: [], errors: [], hellos: [], waiters: [] };

	socket.on("hello", h => w.hellos.push(h));
	socket.on("state", s => {
		w.states.push(s);
		for(let fn of [ ...w.waiters ]) fn();
	});
	socket.on("tables", list => {
		w.tables.push(list);
		for(let fn of [ ...w.waiters ]) fn();
	});
	socket.on("players", list => {
		w.players.push(list);
		for(let fn of [ ...w.waiters ]) fn();
	});
	socket.on("event", e => w.events.push(e));
	socket.on("error", e => w.errors.push(e));

	w.latest = () => w.states[w.states.length - 1];
	w.latestTables = () => w.tables[w.tables.length - 1];
	w.latestPlayers = () => w.players[w.players.length - 1];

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

	// the ack carries the answer; a message the server never answers — an
	// action renamed out from under the test, a handler gone — would wait
	// forever, so the wait itself is bounded and the drift fails the test
	// instead of hanging the suite
	w.emit = (msg, payload) => new Promise((resolve, reject) => {
		let timer = setTimeout(() => reject(new Error("timeout waiting for the " + msg + " ack")), 3000);
		w.socket.emit(msg, payload, ack => {
			clearTimeout(timer);
			resolve(ack);
		});
	});

	w.join = () => w.emit("join", { name: w.name, accountPassword: w.password });
	w.joinTable = tableName => w.emit("join", { name: w.name, accountPassword: w.password, tableName: tableName });
	w.seated = () => w.until(s => s.status === "waiting" && s.you && s.you.seat >= 0, name + " seated");

	// wait for a broadcast table list to satisfy pred (the shared waiters fire
	// on both `state` and `tables`; the predicate picks the match)
	w.tablesUntil = (pred, what, timeout = 3000) => new Promise((resolve, reject) => {
		let finish = () => {
			let list = w.latestTables();
			if(list && pred(list)) {
				clearTimeout(timer);
				w.waiters = w.waiters.filter(x => x !== finish);
				resolve(list);
			}
		};
		let timer = setTimeout(() => {
			w.waiters = w.waiters.filter(x => x !== finish);
			reject(new Error("timeout waiting for " + what + "; tables: " + JSON.stringify(w.latestTables())));
		}, timeout);
		w.waiters.push(finish);
		finish();
	});

	// the same for the connected players' pushes (the registry rides them
	// together, so the shared waiters fire on both)
	w.playersUntil = (pred, what, timeout = 3000) => new Promise((resolve, reject) => {
		let finish = () => {
			let list = w.latestPlayers();
			if(list && pred(list)) {
				clearTimeout(timer);
				w.waiters = w.waiters.filter(x => x !== finish);
				resolve(list);
			}
		};
		let timer = setTimeout(() => {
			w.waiters = w.waiters.filter(x => x !== finish);
			reject(new Error("timeout waiting for " + what + "; players: " + JSON.stringify(w.latestPlayers())));
		}, timeout);
		w.waiters.push(finish);
		finish();
	});

	return w;
}

// join n players and wait until every one of them has a seated state
async function joinAll (srv, count) {
	let players = [];
	for(let i = 0; i < count; i++) players.push(await makePlayer(srv, "Player" + i));
	for(let p of players) {
		let ack = await p.join();
		assert.equal(ack.ok, true, p.name + " joins: " + JSON.stringify(ack));
		await p.seated();
	}
	return players;
}

// the waiting-room state all seated players share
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

test("hello: every connection announces this boot's version", async t => {
	let srvA = await boot(), srvB = await boot();
	let a = makePlayer(srvA, "Ha"), b = makePlayer(srvB, "Hb");
	t.after(() => shutdown(srvA, [a]));
	t.after(() => shutdown(srvB, [b]));

	// the hello arrives on connect, before any join: the version is the
	// package's plus the boot's stamp
	let arrived = async w => {
		for(let i = 0; i < 50 && !w.hellos.length; i++) await sleep(10);
		assert.ok(w.hellos.length, w.name + " got its hello");
	};
	await arrived(a);
	await arrived(b);
	assert.match(a.hellos[0].version, /^\d+\.\d+\.\d+\+\d+\.\d+$/, "the version is package + boot stamp");

	// two boots never share a version — the stamp is the change detector
	// clients reload against, same millisecond or not
	assert.notEqual(a.hellos[0].version, b.hellos[0].version, "each boot marks itself distinctly");

	// the hello carries the server's clock, so the client's countdowns can
	// correct the server-epoch deadlines to its own
	assert.ok(typeof a.hellos[0].now === "number" && isFinite(a.hellos[0].now),
		"the hello carries the server's clock");
	assert.ok(Math.abs(a.hellos[0].now - Date.now()) < 10000,
		"the clock is the server's, now: " + a.hellos[0].now);
});

test("join: seating, state sync, chat, and auto-start", async t => {
	let srv = await boot({ startMs: 60 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	let s = p0.latest();
	assert.equal(s.table, "House Table");
	assert.equal(s.status, "waiting");
	assert.equal(s.sb, 10, "the default blinds ride along in the snapshot");
	assert.equal(s.bb, 25);
	assert.equal(s.players.length, 2);
	assert.equal(s.dealer, "Player0", "first seat holds the button");
	assert.equal(s.you.seat, 0);
	assert.ok(p0.states.some(x => x.status === "waiting" && x.startsAt), "auto-start was scheduled");

	let ack = await p0.emit("chat", { text: "gl hf" });
	assert.equal(ack.ok, true);
	let chat = null;
	for(let i = 0; i < 50 && !chat; i++) {
		chat = p1.events.find(e => e.kind === "chat");
		if(!chat) await sleep(10);
	}
	assert.ok(chat && chat.text === "Player0: gl hf", "chat reaches the table");

	// the grace period expires into a dealt hand
	s = await p0.until(x => x.status === "inhand", "auto-start deals");
	assert.equal(s.stage, 1);
	assert.deepEqual(s.board, []);
	assert.equal(s.you.hand.length, 2, "hole cards go to their owner");
	assert.equal(s.players.find(p => p.id === p1.id).hand, null, "others stay hidden");
	assert.ok(p0.events.some(e => /Hand #1/.test(e.text)), "hand announced");
});

test("start: dealer-only, then a full hand plays out to the next round", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let [p0, p1, p2] = await joinAll(srv, 3);
	t.after(() => shutdown(srv, [p0, p1, p2]));

	let s = p0.latest();
	let dealer = s.players[s.button];
	assert.equal(dealer.id, p0.id);

	let ack = await p1.emit("start", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "not-dealer");

	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand", "dealer starts");
	assert.equal(s.round, 1);

	// hands stay hidden from the others while the hand is live
	assert.equal(s.you.hand.length, 2);
	assert.equal(s.players.find(p => p.id === p2.id).hand, null);

	s = await driveToHandOver([p0, p1, p2]);
	assert.equal(s.status, "showdown");
	assert.equal(s.board.length, 5, "all-call runs the board out");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 3000, "chips conserved");
	assert.ok(s.result.winners.length >= 1, "a winner is named");
	assert.ok(s.result.pots.reduce((sum, p) => sum + p.amount, 0) > 0, "pots were paid");
	assert.ok(s.players.every(p => p.hand === null || p.hand.length === 2), "hands revealed at showdown");
	assert.ok(p0.events.some(e => e.kind === "result" && /wins|split/.test(e.text)), "result logged");

	// back to the waiting room: button moved, round counted
	s = await p0.until(x => x.status === "waiting", "next hand queued");
	assert.equal(s.round, 2);
	assert.equal(s.button, 1);
});

test("show: the uncontested winner puts their hand up for the table", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000, resultMs: 3000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	// the button is shut while the table waits
	let ack = await p0.emit("show", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "no-hand");

	// p0 raises, p1 folds: an uncontested win — the reveal stays shut, but
	// the winner may show
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	let s = await p0.until(x => x.status === "inhand" && x.turn === p0.id, "hand starts");
	ack = await p0.emit("action", { type: "raise", to: s.you.legal.raiseTo });
	assert.equal(ack.ok, true);
	await p1.until(x => x.status === "inhand" && x.turn === p1.id, "p1 to act");
	ack = await p1.emit("action", { type: "fold" });
	assert.equal(ack.ok, true);

	s = await p0.until(x => x.status === "showdown", "showdown reached");
	assert.equal(s.you.showable, true, "the winner may show");
	assert.equal(s.you.hand.length, 2, "the winner still sees their own hand");

	// the folder holds no won hand
	ack = await p1.emit("show", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "rejected");

	// the show puts the winner's hand up for the table — once
	ack = await p0.emit("show", {});
	assert.equal(ack.ok, true, "show acked: " + JSON.stringify(ack));
	let other = await p1.until(x => x.players.find(p => p.id === p0.id).hand !== null, "the show lands");
	assert.equal(other.players.find(p => p.id === p0.id).hand.length, 2, "the winner's hand rides the folder's view");
	assert.ok(p1.events.some(e => e.kind === "action" && e.text === "Player0 shows " + s.you.hand.join(" ")), "the show is logged, naming the cards");

	ack = await p0.emit("show", {});
	assert.equal(ack.ok, false, "the hand shows once");
	assert.equal(ack.code, "rejected");
});

test("blinds: server options flow through to the room and the hand", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000, smallBlind: 25, bigBlind: 50 });
	let [p0, p1, p2] = await joinAll(srv, 3);
	t.after(() => shutdown(srv, [p0, p1, p2]));

	// the waiting snapshot carries the configured blinds
	let s = p0.latest();
	assert.equal(s.sb, 25);
	assert.equal(s.bb, 50);

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand", "hand starts");

	// blinds post at the configured amounts: button 0 → SB p1, BB p2
	assert.equal(s.players.find(p => p.id === p1.id).wager, 25);
	assert.equal(s.players.find(p => p.id === p2.id).wager, 50);
	assert.ok(p0.events.some(e => /blinds 25\/50/.test(e.text)), "the hand is announced with the blinds");

	// the min raise scales with the big blind: p0 (UTG) faces the 50 BB
	assert.equal(s.turn, p0.id, "preflop order is untouched by the blinds");
	assert.equal(s.you.legal.raiseTo, 100);

	s = await driveToHandOver([p0, p1, p2]);
	assert.equal(s.status, "showdown");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 3000, "chips conserved");
});

test("blinds: the schedule escalates hand by hand over the wire", async t => {
	let srv = await boot({ startMs: 60000, turnMs: 5000, resultMs: 120 }, undefined, "s3cret");
	let admin = await makePlayer(srv, "Adm"),
		p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [ admin, p0, p1 ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminCreateTable", { name: "Esc", levels: "10/25, 20/40", escalation: { unit: "rounds", every: 1 } });
	assert.equal(ack.ok, true);

	ack = await p0.emit("join", { name: "Player0", tableName: "Esc", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.emit("join", { name: "Player1", tableName: "Esc", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p1.seated();

	// the waiting snapshot carries the schedule's opening level and its next
	let s = p0.latest();
	assert.equal(s.sb, 10);
	assert.equal(s.escalation.level, 0);
	assert.equal(s.escalation.next.sb, 20);
	assert.equal(s.escalation.next.hand, 2);

	// hand one deals at the opening level
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand" && x.round === 1, "hand one deals");
	assert.equal(s.sb, 10);
	assert.ok(p0.events.some(e => /Hand #1 — blinds 10\/25/.test(e.text)), "hand one announces the opening blinds");

	await driveToHandOver([p0, p1]);
	await p0.until(x => x.status === "waiting", "the table waits again");

	// hand two climbs as it deals: the force-start applies the level
	ack = await admin.emit("adminStartTable", { name: "Esc" });
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand" && x.round === 2, "hand two deals");
	assert.equal(s.sb, 20, "the risen blinds post");
	assert.equal(s.bb, 40);
	assert.equal(s.escalation.level, 1);
	assert.equal(s.escalation.next, null, "the schedule's end holds");
	// heads-up: the button (p1, the seat the button moved to) posts the small
	assert.equal(s.players.find(p => p.id === p1.id).wager, 20);
	assert.equal(s.players.find(p => p.id === p0.id).wager, 40);
	assert.ok(p0.events.some(e => e.text === "The blinds rise to 20/40"), "the rise is logged");
	assert.ok(p0.events.some(e => /Hand #2 — blinds 20\/40/.test(e.text)), "hand two announces the risen blinds");

	// the table empties mid-hand: both players leave, the hand resolves
	// around the gone seats, and the emptied escalating room stays on offer
	// at its opening blinds — the hand count zeroes with them
	ack = await p0.emit("leave", {});
	assert.equal(ack.ok, true);
	ack = await p1.emit("leave", {});
	assert.equal(ack.ok, true);
	await p0.tablesUntil(l => {
		let esc = l.find(x => x.name === "Esc");
		return esc && esc.players === 0 && esc.sb === 10 && esc.bb === 25 && esc.escalation.level === 0;
	}, "the emptied table resets to the opening blinds");

	// fresh joiners deal at the opening level again — hand one, not hand three
	ack = await p0.joinTable("Esc");
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.joinTable("Esc");
	assert.equal(ack.ok, true);
	await p1.seated();
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand" && x.round === 1, "hand one deals again");
	assert.equal(s.sb, 10, "the schedule starts over");
	assert.ok(p0.events.some(e => /Hand #1 — blinds 10\/25/.test(e.text)), "the fresh hand announces the opening blinds");
});

test("action: authorization and payload validation", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	await p0.emit("start", {});
	let s = await p0.until(x => x.status === "inhand", "hand starts");
	assert.equal(s.turn, p0.id, "heads-up: the button acts first preflop");

	// out of turn
	let ack = await p1.emit("action", { type: "check" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "not-your-turn");
	// the failure rides the ack alone — no "error" event copy beside it
	await sleep(20);
	assert.ok(!p1.errors.some(e => e.code === "not-your-turn"), "one failure, one channel");

	// bad payload
	ack = await p0.emit("action", { type: "bet" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "bad-action");

	// short of the min raise and not all-in: rejected by the engine
	let raiseTo = s.you.legal.raiseTo;
	ack = await p0.emit("action", { type: "raise", to: s.bb + 1 });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "rejected");

	// the legal minimum raise goes through
	ack = await p0.emit("action", { type: "raise", to: raiseTo });
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.turn === p1.id, "turn passes to the BB");
	assert.equal(s.players.find(p => p.id === p0.id).wager, raiseTo, "the raise sits in front");
});

test("reconnect: the same playerId resumes the seat mid-hand", async t => {
	let srv = await boot({ startMs: 60, turnMs: 5000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	await p0.until(x => x.status === "inhand", "hand starts");
	let seat = p0.latest().you.seat,
		hand = p0.latest().you.hand;

	p0.socket.disconnect();
	await p1.until(s => s.players.find(p => p.id === p0.id).connected === false, "p0 shows disconnected");

	let p0b = await makePlayer(srv, "Player0");
	t.after(() => p0b.socket.disconnect());
	let ack = await p0b.join();
	assert.equal(ack.ok, true);

	let s = await p0b.until(x => x.status === "inhand" && x.you && x.you.seat === seat, "seat resumed");
	assert.deepEqual(s.you.hand, hand, "same hole cards");
	assert.ok(p0b.events.some(e => /reconnects/.test(e.text)), "reconnect logged");
	assert.equal(p1.latest().players.find(p => p.id === p0.id).connected, true);
});

test("turn timer: an idle actor times out and the hand moves on", async t => {
	let srv = await boot({ startMs: 60, turnMs: 150, resultMs: 200 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	await p0.until(x => x.status === "inhand", "hand starts");
	let s0 = p0.latest();
	assert.ok(s0.turnEndsAt > Date.now(), "a deadline is advertised");

	// nobody acts: heads-up, the button faces a call and times out folding
	let s = await p0.until(x => x.status === "showdown", "timeout ends the hand", 3000);
	assert.ok(p0.events.some(e => /times out/.test(e.text)), "timeout logged");
	assert.deepEqual(s.result.winners, ["Player1"], "the live player takes the pot");
	assert.equal(s.players.find(p => p.id === p1.id).chips, 975 + 35, "SB dead money included");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 2000, "chips conserved");
});

test("leave: standing mid-hand puts street wagers into the pot", async t => {
	let srv = await boot({ startMs: 60, turnMs: 5000, resultMs: 120 });
	let [p0, p1, p2] = await joinAll(srv, 3);
	t.after(() => shutdown(srv, [p0, p1, p2]));

	await p0.until(x => x.status === "inhand", "hand starts");
	await p2.until(x => x.status === "inhand", "p2 sees the hand");
	let cashed = p2.latest().players.find(p => p.id === p2.id).chips;
	assert.equal(cashed, 975, "p2 sits on the big blind");

	let ack = await p2.emit("leave", {});
	assert.equal(ack.ok, true);

	let s = await driveToHandOver([p0, p1]);
	assert.equal(s.status, "showdown", "the hand completes with the repaired turn order");
	assert.equal(s.players.length, 2);
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 3000 - cashed,
		"the leaver cashed out; the table side is conserved");
	// p2 left the room before the log line, so check a seat that stayed
	assert.ok(p0.events.some(e => /leaves the table mid-hand/.test(e.text)), "leave logged");

	// the rejoin is a fresh seat from the bank: the leave's cash-out rode
	// the stand, so the seat opens at the cashed-out stack and the entry
	// empties behind it
	ack = await p2.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the seat's buy-in emptied the entry behind it");
	s = p2.latest();
	assert.equal(s.players.find(p => p.id === p2.id).chips, 975, "the rejoin reseats from the bank at the cashed-out stack");
});

test("move: a mid-hand table move re-buys from the bank at the new table", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [p0, p1]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// a hand runs at the House Table: p1 posts the big blind (975 on the table)
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	// the fresh table for the move: born from the lobby's create — a join
	// never opens a table, it lands on one that exists
	srv.lobby.createTable("High Table");

	// p1 moves to it mid-hand: the old seat frees (the wagers go to
	// the pot as dead money) and the new one is a fresh buy-in from the
	// bank — the move stands (cashing the 975 out) and re-buys like any
	// leave and join, so the seat opens at the cashed-out stack
	ack = await p1.joinTable("High Table");
	assert.equal(ack.ok, true);
	let s = await p1.until(x => x.table === "High Table" && x.you && x.you.seat >= 0, "the move lands");
	assert.equal(s.players.find(p => p.id === p1.id).chips, 975, "the move reseats from the bank at the cashed-out stack");
	assert.equal(ack.bank, 0, "and the seat's buy-in emptied the entry behind it");
	assert.ok(p0.events.some(e => /Player1 leaves the table mid-hand/.test(e.text)), "the old-table stand is logged");

	// the move takes the old room's membership with it: without the leave,
	// the moved socket stays subscribed to the old table and every chat line
	// there keeps landing in its log — Bob's T1 chat reaching Ann at T2
	ack = await p0.emit("chat", { text: "anyone still there?" });
	assert.equal(ack.ok, true);
	await sleep(60);
	assert.ok(p1.events.every(e => e.text !== "Player0: anyone still there?"), "the old table's chat skips the mover");
	assert.ok(p0.events.some(e => e.text === "Player0: anyone still there?"), "the old table still hears itself");
});

test("join: a name clash at the new table keeps the old seat", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		// the same name under another password: another account, another id —
		// the harness password here would derive p0's id and move p0's seat
		// instead of joining
		p2 = await makePlayer(srv, "Player0", "pw2");
	t.after(() => shutdown(srv, [p0, p1, p2]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();
	// the second table is born from the lobby's create — a join never opens one
	srv.lobby.createTable("High Table");
	// the same name is fine across tables
	ack = await p2.joinTable("High Table");
	assert.equal(ack.ok, true);
	await p2.seated();

	// p1's join under the name p2 already holds — the harness pair derives
	// p0's id, so the move aims at p0's account, and the per-table guard
	// trips name-taken against p2's seat
	ack = await p1.emit("join", { name: "Player0", tableName: "High Table", accountPassword: PW });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "name-taken");

	// the refusal cost nothing: p1 still sits at the House Table under their name
	let s = await p1.until(x => x.table === "House Table" && x.you && x.you.seat >= 0, "p1 never left");
	assert.equal(s.players.find(p => p.id === p1.id).name, "Player1", "the seat kept its name");

	// a move under their own free name works as before — the pair rides it,
	// and the session it derives is p1's
	ack = await p1.joinTable("High Table");
	assert.equal(ack.ok, true);
	s = await p1.until(x => x.table === "High Table" && x.you && x.you.seat >= 0, "the move lands");
	assert.equal(s.players.length, 2, "the High Table holds p2 and p1");
});

test("join: an unknown table name falls back to the home table", async t => {
	let srv = await boot({ startMs: 60000 });
	let p0 = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0 ]));

	// a join never opens a table: the stale name — a page reloaded onto a
	// table since deleted, its stored identity remembering it — lands on the
	// permanent home table instead of birthing a room of its own
	let ack = await p0.joinTable("Nowhere");
	assert.equal(ack.ok, true);
	let s = await p0.until(x => x.table === "House Table" && x.you && x.you.seat >= 0, "the fallback seat");
	assert.equal(s.players.find(p => p.id === p0.id).name, "Player0", "the seat is the joiner's");
	assert.equal(srv.sessions.get(p0.id).tableName, "House Table", "the session binds to the home table");

	// no zombie room: the registry is the seeded tables alone
	ack = await p0.emit("listTables", {});
	assert.deepEqual(ack.tables.map(x => x.name), [ "House Table", "5-Minute Blind Rise", "10-Round Blind Rise" ]);

	// the landing is an ordinary join: logged, seated, and playing on offer
	assert.ok(p0.events.some(e => /Player0 joins and takes a seat/.test(e.text)), "the join is logged");
});

test("join: a lobby that seeded no tables refuses the seat", async t => {
	// a tables.json that never was: nothing seeds, there is no home to fall
	// back to, and the join refuses rather than stranding a session
	let srv = await boot({ startMs: 60000 }, undefined, undefined, undefined, undefined, path.join(ledgerDir, "tables-none.json"));
	let p0 = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0 ]));

	let browse = await p0.emit("listTables", {});
	assert.equal(browse.ok, true);
	assert.deepEqual(browse.tables, [], "the registry is empty");

	let ack = await p0.join();
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "no-table");
	assert.equal(srv.sessions.get(p0.id), undefined, "no bound-without-a-seat session is stranded");
});

test("join: a seating failure after the bind cleans the session up", async t => {
	let srv = await boot({ startMs: 60000 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [ p0, p1 ]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();

	// the latent path, forced: joinPlayer's nulls are the name clashes the
	// pre-checks refuse, so nothing on the wire reaches them today — patch
	// the room to answer null, and the failure path (which runs after the
	// session is bound and the old seat freed) must clean up after itself
	// instead of stranding a bound-without-a-seat session in the registry
	let room = srv.lobby.get("House Table"),
		real = room.joinPlayer;
	room.joinPlayer = () => null;
	try {
		ack = await p1.join();
		assert.equal(ack.ok, false);
		assert.equal(ack.code, "name-taken");
		assert.equal(srv.sessions.get(p1.id), undefined, "the stranded session goes");
		assert.equal(srv.lobby.get("House Table").seatOf(p1.id), -1, "no seat was taken");
		let sock = srv.io.sockets.sockets.get(p1.socket.id);
		assert.ok(sock && !sock.rooms.has("table:House Table"), "the socket leaves the room");
	}
	finally {
		room.joinPlayer = real;
	}

	// and the table carries on: the next join seats for real
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();
});

test("join: the table holds nine — a tenth fresh joiner is refused", async t => {
	let srv = await boot({ startMs: 60000 });   // no auto-start: the table just sits waiting
	let players = await joinAll(srv, 9);
	let p9 = await makePlayer(srv, "Player9"),
		spec = await makePlayer(srv, "Watcher");
	t.after(() => shutdown(srv, [ ...players, p9, spec ]));

	// the tenth player is refused with table-full
	let ack = await p9.join();
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "table-full");

	// a seated player resuming their own seat still gets through
	ack = await players[0].join();
	assert.equal(ack.ok, true, "the seated re-join is no fresh join");
	await players[0].seated();

	// spectators take no seat: the full table still watches them in
	ack = await spec.emit("join", { name: "Watcher", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);

	// the registry carries the cap, so the lobby can grey out a full table
	ack = await p9.emit("listTables", {});
	let house = ack.tables.find(x => x.name === "House Table");
	assert.equal(house.players, 9);
	assert.equal(house.max, 9);
});

test("join: a locked table asks its password — the bound session resumes without it", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let admin = await makePlayer(srv, "Adm"),
		p0 = await makePlayer(srv, "Player0"),
		spec = await makePlayer(srv, "Watcher");
	t.after(() => shutdown(srv, [ admin, p0, spec ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminCreateTable", { name: "VIP", password: "s3cret" });
	assert.equal(ack.ok, true);

	// the registry flags the locked table and carries no password on it
	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.find(x => x.name === "VIP").locked, true);
	assert.equal(JSON.stringify(ack.tables).includes("s3cret"), false, "the password never rides the registry");

	// p0 sits at the House Table first: a move to the locked table is a fresh
	// join, and is asked for the password — missing, then wrong
	ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();

	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.find(x => x.name === "House Table").locked, false, "the open table reads unlocked");
	ack = await p0.joinTable("VIP");
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "password-required");
	ack = await p0.emit("join", { name: "Player0", tableName: "VIP", password: "nope", accountPassword: PW });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "bad-password");

	// the refusals cost nothing: the old seat survives the failed move
	let s = p0.latest();
	assert.equal(s.table, "House Table");
	assert.ok(s.you && s.you.seat >= 0, "p0 never left the House Table");

	// the watch is gated the same: a locked table admits no fresh watcher
	ack = await spec.emit("join", { name: "Watcher", tableName: "VIP", spectator: true, accountPassword: PW });
	assert.equal(ack.code, "password-required");

	// the right password seats — and carries the move through
	ack = await p0.emit("join", { name: "Player0", tableName: "VIP", password: "s3cret", accountPassword: PW });
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.table === "VIP" && x.you && x.you.seat >= 0, "the move lands");
	assert.equal(s.players.length, 1);

	// a fresh socket under the same identity resumes the seat without the
	// password: the gate asks fresh joiners, not the bound session
	let p0b = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0b ]));
	ack = await p0b.joinTable("VIP");
	assert.equal(ack.ok, true, "the resume rides the bound session");
	await p0b.seated();
});

test("grace: a seat held through a disconnect is stood when it lapses", async t => {
	let ledgerPath = path.join(ledgerDir, "ledger-grace.json");
	let srv = await boot({ startMs: 5000, graceMs: 150 }, ledgerPath);
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	p0.socket.disconnect();
	await p1.until(s => s.players.find(p => p.id === p0.id).connected === false, "seat shows disconnected");
	let s = await p1.until(x => x.players.length === 1, "grace expires", 3000);
	assert.equal(s.players[0].id, p1.id);
	assert.ok(p1.events.some(e => /Player0 leaves the table$/.test(e.text)), "grace stand logged");

	// the grace stand has nowhere to write: the stacks live in the run, and
	// no admin changed anything — the ledger file never appears
	assert.equal(fs.existsSync(ledgerPath), false, "the grace stand writes no file");
});

test("grace: the lapsed timer stands the seat up in the room it captured", async t => {
	let srv = await boot({ startMs: 60000, graceMs: 400 });
	let p0 = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0 ]));

	// the table is born from the lobby's create — a join never opens one
	srv.lobby.createTable("Temp Table");
	let ack = await p0.joinTable("Temp Table");
	assert.equal(ack.ok, true);
	await p0.until(s => s.table === "Temp Table" && s.you && s.you.seat >= 0, "seated at Temp");

	// the socket drops: the grace timer arms against the Temp room
	p0.socket.disconnect();
	for(let i = 0; i < 50 && !srv.sessions.get(p0.id).graceEndsAt; i++) await sleep(10);
	assert.ok(srv.sessions.get(p0.id).graceEndsAt, "the grace timer armed");

	// the room goes away without a sweep — the path no shipped removal
	// takes today, and the invariant the capture guards: the registry
	// loses the room (the sessions and their timers would normally ride
	// with it), and a namesake is born in its place before the grace lapses
	srv.lobby.rooms.delete("Temp Table");
	let reborn = srv.lobby.getOrCreate("Temp Table");
	assert.ok(reborn, "the namesake is born");

	// the lapse stands the seat up in the captured room, never the reborn
	// namesake: the stand empties the captured room, and a room outlives
	// its players — the emptying takes nothing down, so the namesake holds
	// the registry's Temp entry untouched. (A timer resolving the room by
	// name at fire time would instead stand the seat up in the namesake —
	// where the seat is not — and leave it.)
	await sleep(600);
	assert.equal(srv.sessions.get(p0.id), undefined, "the session went with the lapse");
	assert.equal(srv.lobby.get("Temp Table"), reborn, "the lapse stood the captured room's seat; the namesake holds the entry");
});

test("stand: the auto-start countdown dies with the second player", async t => {
	// a startMs long enough that the armed timer is still running when the
	// second player leaves
	let srv = await boot({ startMs: 800, turnMs: 5000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	// the auto-start is armed: a snapshot advertises the countdown
	await p0.until(x => !!x.startsAt, "the countdown arms");

	let ack = await p1.emit("leave", {});
	assert.equal(ack.ok, true);

	// the stand's own sync must carry no countdown: the stale startsAt used
	// to ride along until the timer finally fired into the lone table
	let s = await p0.until(x => x.players.length === 1, "the table holds one");
	assert.equal(s.startsAt, null, "the stand's sync carries no stale countdown");

	// and it stays dead: past the old timer's firing time, no hand follows
	await sleep(1000);
	s = p0.latest();
	assert.equal(s.status, "waiting", "a lone table is never dealt");
	assert.equal(s.startsAt, null, "the countdown stays dead");
});

test("start: the hand waits for a disconnected seat, and the reconnect re-arms", async t => {
	// startMs long enough that the armed countdown survives the joinAll
	// round trips until the disconnect lands
	let srv = await boot({ startMs: 800, turnMs: 5000 }, undefined, "s3cret");
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	// the auto-start is armed with both seats live
	await p0.until(x => !!x.startsAt, "the countdown arms");

	// p1 drops: the countdown dies with the seat going down — the same sync
	// that marks the seat disconnected carries no startsAt
	p1.socket.disconnect();
	let s = await p0.until(x => x.players.find(p => p.id === p1.id).connected === false, "p1 shows disconnected");
	assert.equal(s.startsAt, null, "the disconnect kills the armed countdown");

	// and it stays dead: past the armed timer's firing time, the gate holds
	await sleep(1000);
	s = p0.latest();
	assert.equal(s.status, "waiting", "the away seat holds the start");
	assert.ok(p0.events.every(e => !/Hand #/.test(e.text)), "no hand was dealt to the away seat");

	// the dealer's start refuses against the away seat, naming it
	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "disconnected");
	assert.match(ack.message, /the hand waits for Player1 to reconnect/);

	// the admin's force-start carries the same gate
	let admin = await makePlayer(srv, "Adm");
	t.after(() => admin.socket.disconnect());
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminStartTable", { name: "House Table" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "disconnected");

	// the reconnect re-arms the countdown, and the hand starts on its own
	let p1b = await makePlayer(srv, "Player1");
	t.after(() => p1b.socket.disconnect());
	ack = await p1b.join();
	assert.equal(ack.ok, true);
	await p1b.until(x => !!x.startsAt, "the countdown re-arms");
	s = await p1b.until(x => x.status === "inhand", "the hand starts", 3000);
	assert.equal(s.players.length, 2);
	assert.ok(s.players.every(p => p.connected), "every seat live for the deal");
});

test("away: the sit-out toggle over the wire — the gate, the fold, the next deal", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000, resultMs: 300 });
	let [p0, p1, p2] = await joinAll(srv, 3);
	let s;
	t.after(() => shutdown(srv, [p0, p1, p2]));

	// a seatless session holds no toggle
	let guest = await makePlayer(srv, "Guest");
	t.after(() => guest.socket.disconnect());
	let ack = await guest.emit("away", { away: true });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "not-seated");

	// two of the three sit out: one live seat — the dealer's start refuses
	// too-few, and the armed auto-start dies with the emptied gate
	ack = await p1.emit("away", { away: true });
	assert.equal(ack.ok, true);
	assert.equal(ack.away, true);
	ack = await p2.emit("away", { away: true });
	assert.equal(ack.ok, true);
	await p0.until(x => x.players.find(p => p.id === p1.id).away === true &&
		x.players.find(p => p.id === p2.id).away === true &&
		x.startsAt === null, "the sitters settle and the countdown dies");

	ack = await p0.emit("start", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "too-few");

	// one comes back: two live seats start, and the hand deals without the
	// sitter — no hand, no blind, heads-up between the live pair
	ack = await p2.emit("away", { away: false });
	assert.equal(ack.ok, true);
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true, "the dealer's start rolls on without the sitter");
	s = await p0.until(x => x.status === "inhand", "the hand starts");
	assert.equal(s.players.find(p => p.id === p1.id).wager, 0, "the sitter posts no blind");
	assert.equal(s.players.filter(p => p.wager > 0).length, 2, "only the live blinds posted");

	// the sitter's own view: no hole cards of their own
	let own = await p1.until(x => x.status === "inhand" && x.you && x.you.seat >= 0, "the sitter settles");
	assert.equal(own.you.hand, null, "the sitter draws no hand");
	assert.equal(own.players.find(p => p.id === p1.id).away, true);

	// p0 (the button, small blind) completes; the turn walks past the sitter
	// to p2 — and p2 sitting out on the turn folds at once, uncontested
	ack = await p0.emit("action", { type: "call" });
	assert.equal(ack.ok, true);
	await p0.until(x => x.turn === p2.id, "the turn reaches the second live seat");
	ack = await p2.emit("away", { away: true });
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "showdown", "the fold-down resolves");
	assert.deepEqual(s.result.winners, [ "Player0" ], "the uncontested pot is the survivor's");
	assert.ok(p0.events.some(e => e.text === "Player2 sits out"), "the sitting-out is logged");
	assert.ok(p0.events.some(e => e.text === "Player2 folds"), "the on-turn fold is logged");

	// the next hand: both sitters come back, the button has moved, and the
	// dealer starts — the returning seat is dealt into
	await p0.until(x => x.status === "waiting", "the results clear");
	ack = await p1.emit("away", { away: false });
	assert.equal(ack.ok, true);
	ack = await p2.emit("away", { away: false });
	assert.equal(ack.ok, true);
	await p1.until(x => x.dealer === "Player1", "the button moved");
	ack = await p1.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p1.until(x => x.status === "inhand" && x.round === 2, "the second hand deals");
	let back = s.players.find(p => p.id === p2.id);
	assert.equal(back.away, false);
	assert.ok(back.wager > 0, "the returning seat posts its blind");
	let p2own = await p2.until(x => x.status === "inhand" && x.you && x.you.hand && x.you.hand.length === 2, "the returning seat is dealt in");
	assert.equal(p2own.you.hand.length, 2, "the way back deals cards with the next hand");
});

test("start: a seatless disconnect leaves the armed countdown alone", async t => {
	// the gate waits on seats, so only a seat going down may kill the
	// countdown: a spectator's drop holds no seat for it, and nothing but a
	// join, a stand, or the next hand re-arms a killed one — a startable
	// table would wait forever
	let srv = await boot({ startMs: 1500, turnMs: 5000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	await p0.until(x => !!x.startsAt, "the countdown arms");

	let spec = await makePlayer(srv, "Wendy");
	t.after(() => spec.socket.disconnect());
	let ack = await spec.emit("join", { name: "Wendy", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	await spec.until(x => x.spectator === true, "the watcher settles");

	// the watcher's tab closes: the disconnect handler's own sync lands,
	// and it must still carry the countdown
	let before = p0.states.length;
	spec.socket.disconnect();
	let waited = Date.now() + 3000;
	while(p0.states.length <= before && Date.now() < waited) await sleep(20);
	assert.ok(p0.states.length > before, "the disconnect synced the table");
	let s = p0.latest();
	assert.ok(s.startsAt !== null, "a seatless disconnect keeps the countdown alive");

	// and the hand starts on its own: both seats were live all along
	s = await p0.until(x => x.status === "inhand", "the hand starts", 3000);
	assert.ok(s.players.every(p => p.connected), "every seat live for the deal");
});

test("replaced: a second socket under the same identity takes the seat", async t => {
	let srv = await boot({ startMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [p0]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();

	// a second window of the same browser: same stored identity, same name
	let p0b = await makePlayer(srv, "Player0");
	t.after(() => p0b.socket.disconnect());
	ack = await p0b.join();
	assert.equal(ack.ok, true, "the seat resumes by identity, not by name clash");

	// the first window is told, and its ghost actions fail not-seated
	let waited = Date.now() + 3000;
	while(!p0.errors.some(e => e.code === "replaced") && Date.now() < waited) await sleep(20);
	assert.ok(p0.errors.some(e => e.code === "replaced"), "the old socket is pushed replaced");
	ack = await p0.emit("chat", { text: "hello" });
	assert.equal(ack.code, "not-seated");

	// while the new socket holds the seat, the admin roster still shows the
	// player — held and live
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => admin.socket.disconnect());
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	let row = ack.players.find(p => p.id === p0.id);
	assert.ok(row, "the roster shows the player");
	assert.equal(row.connected, true, "held by the new socket");
});

test("spectate: a watcher follows the hand without a seat or hole cards", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000, resultMs: 3000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	// joining with the spectator flag takes no seat
	let spec = await makePlayer(srv, "Wendy");
	let ack = await spec.emit("join", { name: "Wendy", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);

	let s = await spec.until(x => x.spectator === true && x.status === "waiting", "spectator state");
	assert.equal(s.you, null, "a spectator holds no seat");
	assert.equal(s.players.length, 2, "the spectator is not counted");
	assert.ok(p0.events.some(e => /Wendy joins to watch/.test(e.text)), "join logged");

	// the dealer starts; the watcher follows the action live
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	s = await spec.until(x => x.status === "inhand", "spectator sees the hand");
	assert.equal(s.you, null);
	assert.ok(s.players.every(p => p.hand === null), "no hole cards mid-hand");
	assert.ok(s.turn === p0.id || s.turn === p1.id, "the turn order ignores the spectator");

	// the spectator can act at nobody's beckoning
	ack = await spec.emit("action", { type: "check" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "not-your-turn");

	// the hand plays out untouched: chips stay on the two-players side
	s = await driveToHandOver([p0, p1]);
	assert.equal(s.status, "showdown");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 2000, "chips conserved without the spectator");

	s = await spec.until(x => x.status === "showdown", "spectator sees the showdown");
	assert.equal(s.board.length, 5, "the board ran out for the watcher too");
	assert.ok(s.players.every(p => p.hand === null), "the reveal skips spectators");
	assert.ok(s.result && s.result.winners.length >= 1, "the result is public");

	// a reload resumes the watch through the same join flag
	spec.socket.disconnect();
	let spec2 = await makePlayer(srv, "Wendy");
	t.after(() => spec2.socket.disconnect());
	ack = await spec2.emit("join", { name: "Wendy", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	s = await spec2.until(x => x.spectator === true && x.you === null, "the watch resumes");
	assert.ok(spec2.events.some(e => /Wendy reconnects/.test(e.text)), "reconnect logged");

	// leaving the watch works like anyone else's
	ack = await spec2.emit("leave", {});
	assert.equal(ack.ok, true);
	assert.equal(srv.sessions.get(spec.id), undefined, "the session is gone");
	let after = await p0.until(x => x.players.length === 2, "the table goes on");
	assert.equal(after.players.length, 2, "the players never noticed");
});

test("join: a seated player flipping to spectate logs a fresh watch, not a reconnect", async t => {
	let srv = await boot({ startMs: 60000 });
	let [p0, p1] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [p0, p1]));

	// the same identity joins again as a spectator: the session's type is
	// already "spectator" by the time the join logs, so the line must read
	// the type the session carried *before* the bind
	let flip = await makePlayer(srv, "Player0");
	t.after(() => flip.socket.disconnect());
	let ack = await flip.emit("join", { name: "Player0", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);

	let watched = null;
	for(let i = 0; i < 50 && !watched; i++) {
		watched = flip.events.find(e => e.kind === "join" && /Player0 joins to watch/.test(e.text));
		if(!watched) await sleep(10);
	}
	assert.ok(watched, "the seat flip logs as a fresh watch");
	assert.equal(flip.events.some(e => e.kind === "join" && /Player0 reconnects/.test(e.text)), false,
		"the flip is not a reconnect");
});

test("lobby: listTables answers the registry, broadcasts track join and leave", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [p0, p1]));

	// the registry carries the seeded defaults: the home table on offer from
	// the server's first moment, the tables.json seed and all
	let ack = await p0.emit("listTables", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.tables.map(x => x.name), [ "House Table", "5-Minute Blind Rise", "10-Round Blind Rise" ]);
	assert.deepEqual(ack.tables[0], { name: "House Table", players: 0, max: 9, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true });

	// joinLobby answers the same way
	ack = await p1.emit("joinLobby", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.tables.map(x => x.name), [ "House Table", "5-Minute Blind Rise", "10-Round Blind Rise" ]);

	// p0 joins the home table: the seat count moves for everyone watching
	ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();

	let list = await p1.tablesUntil(l => {
		let house = l.find(x => x.name === "House Table");
		return house && house.players === 1;
	}, "the seat fills");

	// p1 joins the same table: the seat count moves for the watchers
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();
	list = await p0.tablesUntil(l => {
		let house = l.find(x => x.name === "House Table");
		return house && house.players === 2;
	}, "the seat fills");

	// a new named table: born from the lobby's create line — a join never
	// opens one — and joining it puts it on offer
	let p2 = await makePlayer(srv, "Player2");
	t.after(() => p2.socket.disconnect());
	srv.lobby.createTable("High Table");
	ack = await p2.joinTable("High Table");
	assert.equal(ack.ok, true);
	await p2.seated();

	// the create's own broadcast lands before the join's: wait for the seat,
	// not just the row
	list = await p0.tablesUntil(l => {
		let high = l.find(x => x.name === "High Table");
		return high && high.players === 1;
	}, "the new table shows up seated");
	let names = list.map(x => x.name).sort();
	assert.deepEqual(names, [ "10-Round Blind Rise", "5-Minute Blind Rise", "High Table", "House Table" ]);
	assert.deepEqual(list.find(x => x.name === "High Table"),
		{ name: "High Table", players: 1, max: 9, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: false, default: false });
	assert.equal(list.find(x => x.name === "House Table").home, true);

	// the list on demand matches the broadcast
	ack = await p2.emit("listTables", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.tables.map(x => x.name).sort(), [ "10-Round Blind Rise", "5-Minute Blind Rise", "High Table", "House Table" ]);

	// p2 leaves: the emptied table stays on offer at zero seats — a room
	// outlives its players — while the home table keeps its two
	ack = await p2.emit("leave", {});
	assert.equal(ack.ok, true);
	list = await p0.tablesUntil(l => {
		let high = l.find(x => x.name === "High Table");
		return high && high.players === 0;
	}, "the emptied table stays");
	assert.equal(list.length, 4, "the seeded tables and the emptied one");
	assert.equal(list.find(x => x.name === "High Table").players, 0);
	assert.equal(list.find(x => x.name === "House Table").players, 2, "the other table kept its players");
});

test("lobby: a running hand is reflected in the registry", async t => {
	let srv = await boot({ startMs: 60, turnMs: 300, resultMs: 200 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [p0, p1]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	ack = await p1.join();
	assert.equal(ack.ok, true);

	// the auto-started hand flips the table's status for the watchers
	let list = await p0.tablesUntil(l => l[0] && l[0].status === "inhand", "the hand shows live");
	assert.equal(list[0].players, 2);

	// the idle hand times out and the table waits again
	list = await p0.tablesUntil(l => l[0].status === "waiting", "the table waits again");
	assert.equal(list[0].players, 2);
});

test("lobby: the connected players ride the registry pushes", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 });
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		p2 = await makePlayer(srv, "Player2");
	t.after(() => shutdown(srv, [ p0, p1, p2 ]));

	// the registry's own ack carries the players beside the tables: the
	// joiner shows up seated under the table, nobody else on the server yet
	let ack = await p0.join();
	assert.equal(ack.ok, true);
	ack = await p1.emit("listTables", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.players, [ { id: p0.id, name: "Player0", table: "House Table", status: "seated" } ]);

	// every join pushes the list to all sockets: Player1 sees both players
	ack = await p1.join();
	assert.equal(ack.ok, true);
	let list = await p0.playersUntil(l => l.length === 2, "both players connected");
	assert.deepEqual(list.map(p => p.name).sort(), [ "Player0", "Player1" ]);

	// the watch joins beside them, cued as watching — no seat, same table
	ack = await p2.emit("join", { name: "Player2", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	list = await p1.playersUntil(l => l.some(p => p.id === p2.id), "the watch shows up");
	assert.equal(list.find(p => p.id === p2.id).status, "watching");

	// a dropped window leaves the list at once: the grace holds the seat,
	// not the connected column
	p0.socket.disconnect();
	list = await p1.playersUntil(l => !l.some(p => p.id === p0.id), "the dropped window leaves the list");
	assert.equal(list.some(p => p.id === p2.id && p.status === "watching"), true, "the watch stays");
});

test("lobby: the lobby browsers ride the lists — presence over the wire", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		bree = await makePlayer(srv, "Bree"),
		cat = await makePlayer(srv, "Cat"),
		all = [ p0, bree, cat ];
	t.after(() => shutdown(srv, all));

	// an anonymous browse holds no identity: nobody on the server, nobody on
	// the list — not even the asker
	let ack = await p0.emit("listTables", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.players, [], "the anonymous browse notes no presence");

	// the pair-bearing browse holds the lobby screen: the browser's own ack
	// answers its lobby row — no join, no seat, no session
	ack = await bree.emit("listTables", { name: "Bree", accountPassword: PW });
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.players.find(p => p.id === bree.id),
		{ id: bree.id, name: "Bree", table: "", status: "lobby" },
		"the browser reads as the lobby");

	// the arrival is news: every other window's column takes it
	let list = await p0.playersUntil(l => l.some(p => p.id === bree.id && p.status === "lobby"), "the browser shows up");
	assert.equal(list.find(p => p.id === bree.id).table, "", "the lobby row carries no table");

	// the admin's roster carries the browser beside the seats — the balance
	// the lazy grant mints as the chips
	let admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ admin ]));
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminRoster", {});
	assert.deepEqual(ack.players.find(p => p.id === bree.id), {
		id: bree.id, name: "Bree", table: "lobby", status: "lobby",
		chips: 1000, wager: null, total: null, away: null, connected: true
	}, "the browser's row carries the bank's balance");

	// the browser joins: the presence yields to the session — the row turns
	// seated and stands once, the roster's lobby row gone behind the seat
	ack = await bree.join();
	assert.equal(ack.ok, true);
	await bree.seated();
	list = await p0.playersUntil(l => l.some(p => p.id === bree.id && p.status === "seated"), "the browser's row turns seated");
	assert.equal(list.filter(p => p.id === bree.id).length, 1, "the seat's row stands alone");
	ack = await admin.emit("adminRoster", {});
	assert.equal(ack.players.some(p => p.id === bree.id && p.status === "lobby"), false, "the roster reads the seat, not the browser");

	// the browser's window drops while still browsing: the presence goes
	// with the socket, and the column loses it at once
	ack = await cat.emit("listTables", { name: "Cat", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p0.playersUntil(l => l.some(p => p.id === cat.id && p.status === "lobby"), "the second browser shows up");
	cat.socket.disconnect();
	list = await p0.playersUntil(l => !l.some(p => p.id === cat.id), "the dropped browser leaves the list");
	assert.equal(list.some(p => p.id === bree.id), true, "the seated player stays");
});

test("bust: a zeroed seat cannot start a hand with one player", async t => {
	// a long startMs keeps the auto-start out of the way: the hand only
	// begins when the dealer presses start
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [p0, p1]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the reported scenario: both players leave, then rejoin — the emptied
	// room stays put (a room outlives its players), fresh buy-ins and all
	await p0.emit("leave", {});
	await p1.emit("leave", {});
	ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the busted stack arrives by the hand's own drift: the seat's knob
	// zeroes the stack — the bank is the admin's edit, and it is off-table money
	let admin = await makePlayer(srv, "Adm");
	t.after(() => admin.socket.disconnect());
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 0;

	// the dealer presses start: p0 cannot cover the big blind, so the hand
	// refuses instead of dealing a one-player hand — and the refusal sits the
	// busted seat out instead of clearing it
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "too-few");

	// p0's seat stays at the table, flagged away, and the table waits for a
	// real second player
	let s = await p1.until(x => x.status === "waiting" && x.players.find(p => p.id === p0.id).away === true, "the busted seat sits out");
	assert.equal(s.players.length, 2, "the busted seat stays");
	assert.ok(p1.events.some(e => /Player0 is out of chips and sits out/.test(e.text)), "the sit-out is logged");
	assert.ok(p1.states.every(x => x.status === "waiting"), "no one-player hand was ever dealt");

	// the busted player stays on the admin roster, seated and flagged away
	ack = await admin.emit("adminRoster", {});
	let sitter = ack.players.find(p => p.id === p0.id);
	assert.ok(sitter, "the busted player stays on the roster");
	assert.equal(sitter.name, "Player0");
	assert.equal(sitter.away, true);
	assert.equal(sitter.chips, 0);
});

test("sit-out: the busted seat stays, the re-buy rides the bank, and the hand runs", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the busted stack arrives by the hand's own drift: the seat's knob
	// zeroes the stack
	await admin.emit("adminLogin", { password: "s3cret" });
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 0;

	// the dealer starts: busted p0 sits out before the count — the refusal
	// names the too-few, and p0's own view keeps the seat, flagged away
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "too-few");

	let s = await p0.until(x => x.players.find(p => p.id === p0.id).away === true, "p0's sit-out");
	assert.equal(s.spectator, false, "the sitter holds a seat");
	assert.ok(s.you && s.you.seat >= 0, "the seat stays");
	assert.equal(s.you.hand, null, "the sitter draws no hand");
	assert.ok(p0.events.some(e => /Player0 is out of chips and sits out/.test(e.text)), "the sit-out is logged");

	// the top-up rides the bank: the admin's edit lands on the off-table
	// balance, the busted seat cashes out onto it, and the rejoin re-buys at
	// the new figure — the seat standing fresh, no toggle needed
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 500 });
	assert.deepEqual(ack, { ok: true, balance: 500 });
	ack = await p0.emit("leave", {});
	assert.equal(ack.bank, 500, "the busted stack cashed out onto the edited balance");
	ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the re-buy emptied the balance");
	s = await p0.until(x => x.players.find(p => p.id === p0.id).chips === 500, "the re-buy lands");
	assert.equal(s.players.find(p => p.id === p0.id).away, false, "the fresh seat is in from the start");

	// and a real hand starts on the dealer's own start — the busted seat's
	// stand and rejoin may have shifted the button, so the dealer's name
	// reads it off the snapshot
	let dealer = s.dealer === "Player0" ? p0 : p1;
	ack = await dealer.emit("start", {});
	assert.equal(ack.ok, true, "the start lands: " + JSON.stringify(ack));
	s = await p0.until(x => x.status === "inhand", "the hand runs");
	assert.equal(s.players.length, 2, "both seats were there all along");
});

test("admin: the gate, the live roster, and the bank edit", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the admin page's socket: it never joins a table, it just signs in
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [p0, p1, admin]));

	// gated until the right password lands
	ack = await admin.emit("adminRoster", {});
	assert.equal(ack.code, "not-admin");
	ack = await admin.emit("adminLogin", { password: "nope" });
	assert.equal(ack.code, "bad-password");
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 5000 });
	assert.equal(ack.code, "not-admin");

	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	// the ids are opaque hashes now: sort both sides, the order meaningless
	assert.deepEqual(ack.players.map(p => p.id).sort(), [ p0.id, p1.id ].sort());
	let p0row = ack.players.find(p => p.id === p0.id);
	assert.equal(p0row.chips, 1000);
	assert.equal(p0row.table, "House Table");
	assert.equal(p0row.connected, true);

	// the edit lands on the bank alone: the ack carries the new balance, the
	// ledger rides it, and the felt keeps the run's own money — the seated
	// stack rides untouched until the next buy-in
	let pushed = new Promise(resolve => admin.socket.once("adminLedger", resolve));
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 2500 });
	assert.deepEqual(ack, { ok: true, balance: 2500 });
	let ledger = await pushed;
	assert.deepEqual(ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [ [ p0.id, "bank", "Player0", 0, 2500 ] ],
		"the edit rides the ledger, named, tabled the bank, before and after");
	ack = await admin.emit("adminBank", {});
	assert.equal(ack.bank.find(e => e.id === p0.id).balance, 2500, "the bank view carries the figure");
	await sleep(30);
	assert.equal(p0.latest().players.find(p => p.id === p0.id).chips, 1000, "the seated stack rides untouched");

	// mid-hand the edit still lands on the bank: the felt does not move
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(s => s.status === "inhand", "the hand runs");
	ack = await admin.emit("adminSetBalance", { playerId: p1.id, balance: 5000 });
	assert.equal(ack.ok, true);
	await sleep(30);
	assert.notEqual(p1.latest().players.find(p => p.id === p1.id).chips, 5000, "the felt ignores the bank");

	// joins and leaves ride the same push: p1 leaves, the roster drops them
	let gone = new Promise(resolve => admin.socket.once("adminRoster", resolve));
	ack = await p1.emit("leave", {});
	assert.equal(ack.ok, true);
	let roster = await gone;
	assert.deepEqual(roster.map(p => p.id), [ p0.id ]);

	// refusals
	ack = await admin.emit("adminSetBalance", { playerId: "nobody", balance: 10 });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 1.5 });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: -5 });
	assert.equal(ack.code, "bad-payload");
});

test("admin: reset all returns every stack to the default buy-in", async t => {
	let ledgerPath = path.join(ledgerDir, "ledger-reset.json");
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, ledgerPath, "s3cret");
	let [ p0, p1 ] = await joinAll(srv, 2);
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	// the gate holds: an unsigned socket cannot reset
	let ack = await admin.emit("adminResetAll", {});
	assert.equal(ack.code, "not-admin");

	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// drift the stacks: the seats' own knobs — the bank is the admin's edit,
	// and it is off-table money
	let house = srv.lobby.get("House Table");
	house.table.getPlayer(p0.id).chips = 2500;
	house.table.getPlayer(p1.id).chips = 400;

	// the reset: every stack goes back to the default buy-in, live on the
	// roster, on the felt, and in the log
	let pushed = new Promise(resolve => admin.socket.once("adminRoster", resolve));
	ack = await admin.emit("adminResetAll", {});
	assert.deepEqual(ack, { ok: true, chips: 1000, players: 2, bank: 0 }, "the bank half moves nothing — both entries already sit at their seated zero");

	let roster = await pushed;
	assert.deepEqual(roster.map(p => p.chips).sort(), [ 1000, 1000 ]);
	await p0.until(s => s.players.find(p => p.id === p0.id).chips === 1000, "the snapshot syncs");
	await p1.until(s => s.players.find(p => p.id === p1.id).chips === 1000, "the snapshot syncs");
	assert.ok(p0.events.some(e => /The admin resets every stack to 1000 chips/.test(e.text)), "the reset is logged");

	// the ledger keeps the history of the whole run: the reset's own walks,
	// one entry per change, newest first — and the file holds the same
	// history, oldest first
	ack = await admin.emit("adminLedger", {});
	assert.deepEqual(ack.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [
		[ p1.id, "House Table", "Player1", 400, 1000 ],
		[ p0.id, "House Table", "Player0", 2500, 1000 ]
	], "the reset's own walks ride the ledger");
	let file = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.from, e.to ]), [
		[ p0.id, 2500, 1000 ],
		[ p1.id, 400, 1000 ]
	], "the ledger rides the file through the whole run");

	// and a rejoiner takes a fresh buy-in — the default, as ever
	ack = await p1.emit("leave", {});
	assert.equal(ack.ok, true);
	ack = await p1.join();
	assert.equal(ack.ok, true);
	let s = await p1.seated();
	assert.equal(s.players.find(p => p.id === p1.id).chips, 1000, "the re-seat re-buys at the default");
});

test("admin: the login gate throttles repeated wrong passwords", async t => {
	// a short lock keeps the test quick: three failures lock for 200ms
	let srv = await boot({}, undefined, "s3cret", { maxFails: 3, lockMs: 200 });
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [admin]));

	for(let i = 0; i < 3; i++) {
		let ack = await admin.emit("adminLogin", { password: "nope" });
		assert.equal(ack.code, "bad-password");
	}

	// the lock answers before the password is read: even the right one waits,
	// and the socket stays out of the gated messages
	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.code, "locked");
	assert.match(ack.message, /try again in/);
	ack = await admin.emit("adminRoster", {});
	assert.equal(ack.code, "not-admin");

	// and when the lock lifts, the right password signs in
	await sleep(250);
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
});

test("admin: sit-outs, tables, broadcasts, sessions, and sign-out", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the admin page's socket: it never joins a table, it just signs in
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the registry: the room, its player count, and its blinds
	ack = await admin.emit("adminTables", {});
	assert.equal(ack.ok, true);
	let house = ack.tables.find(x => x.name === "House Table");
	assert.ok(house, "the table is on offer");
	assert.equal(house.players, 2);
	assert.equal(house.sb + "/" + house.bb, "10/25");
	assert.equal(house.home, true, "the home row is flagged");
	assert.equal(house.default, true, "the seed's rows carry the default flag");
	assert.equal(ack.tables.find(x => x.name === "5-Minute Blind Rise").default, true, "so do the file's other tables");

	// the sessions: the two game sockets, bound and live, holding no grace.
	// The admin socket itself never joined, so it holds no session
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.ok, true);
	// the ids are opaque hashes now: sort both sides, the order meaningless
	assert.deepEqual(ack.sessions.map(s => s.id).sort(), [ p0.id, p1.id ].sort());
	assert.ok(ack.sessions.every(s => s.connected && s.graceLeftMs === null));

	// the announcement reaches the seated table's log, trimmed
	ack = await admin.emit("adminBroadcast", { text: "  five more minutes  " });
	assert.equal(ack.ok, true);
	await sleep(30);
	assert.ok(p0.events.some(e => /The admin announces: five more minutes/.test(e.text)), "the announcement is logged");

	// the force-start: a hand runs without the dealer's intent
	ack = await admin.emit("adminStartTable", { name: "House Table" });
	assert.equal(ack.ok, true);
	await p0.until(s => s.status === "inhand", "the hand runs");

	// the refusals: the home table refuses the close and the delete, seated
	// or not — the refusal is the most specific answer the table gets — and
	// the file's other tables refuse the close and the delete alike with
	// their own word: the seed is the boot's, not the run's
	ack = await admin.emit("adminCloseTable", { name: "House Table" });
	assert.equal(ack.code, "home");
	ack = await admin.emit("adminDeleteTable", { name: "House Table" });
	assert.equal(ack.code, "home");
	ack = await admin.emit("adminCloseTable", { name: "5-Minute Blind Rise" });
	assert.equal(ack.code, "default", "a default table refuses the close");
	ack = await admin.emit("adminDeleteTable", { name: "5-Minute Blind Rise" });
	assert.equal(ack.code, "default", "and the delete");
	ack = await admin.emit("adminTables", {});
	assert.ok(ack.tables.some(x => x.name === "5-Minute Blind Rise"), "and it stays on offer");

	// a spectator watches a room of their own — opened by the admin's create
	// line, for a join never opens one; closing the empty table drops
	// the room and the sessions bound to it
	let cat = await makePlayer(srv, "Cat");
	t.after(() => cat.socket.disconnect());
	ack = await admin.emit("adminCreateTable", { name: "Ghost Table" });
	assert.equal(ack.ok, true);
	ack = await cat.emit("join", { name: "Cat", tableName: "Ghost Table", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	await cat.until(x => x.table === "Ghost Table", "the watcher settles");

	ack = await admin.emit("adminCloseTable", { name: "Ghost Table" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.some(x => x.name === "Ghost Table"), false, "the empty table is gone");
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === cat.id), false, "the spectator's session went with the room");

	// the admin sits p1 out mid-hand: the live hand folds at once, and the
	// seat, the chips, and the session stay, the seat flagged away
	ack = await admin.emit("adminSitOut", { playerId: p1.id });
	assert.deepEqual(ack, { ok: true, name: "Player1" });
	assert.ok(p1.events.some(e => /The admin sits out Player1/.test(e.text)), "the sit-out is attributed");
	let s = await p1.until(x => x.players.find(p => p.id === p1.id).away === true, "the sitter's seat");
	assert.ok(s.you && s.you.seat >= 0, "the seat stays");
	// the fold-down resolves and the room waits again
	await p0.until(x => x.status === "waiting", "the fold-down resolves");

	// the roster carries the sitter, flagged away
	ack = await admin.emit("adminRoster", {});
	assert.equal(ack.players.find(p => p.id === p1.id).away, true);

	// the admin ends the sitter's session: the seat stands, the stack cashes
	// out, and the socket stays — a seatless session now
	ack = await admin.emit("adminEndSession", { playerId: p1.id });
	assert.deepEqual(ack, { ok: true, name: "Player1" });
	assert.ok(srv.sessions.get(p1.id), "the ended seat keeps its session while the socket lives");

	// the registry rides the end's own push: the column reads the seatless
	// session as the watch, not a seat — the seat decides the status, not
	// the session's type
	await p0.playersUntil(l => {
		let row = l.find(p => p.id === p1.id);
		return !!row && row.status === "watching";
	}, "the seatless session reads as the watch");

	// ending a seatless session drops it: the socket goes with it — detached
	// from the table's room and pushed back to the lobby, the kick's own
	// shape, or the connected spectator's window would keep collecting the
	// room's pushes with no session behind them
	ack = await admin.emit("adminEndSession", { playerId: p1.id });
	assert.equal(ack.ok, true);
	assert.equal(ack.dropped, true);
	for(let i = 0; i < 25 && !p1.errors.length; i++) await sleep(20);
	assert.equal(p1.errors.length, 1, "the dropped window is pushed exactly once");
	assert.equal(p1.errors[0].code, "kicked");
	assert.match(p1.errors[0].message, /the admin ended your session/);
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === p1.id), false, "the dropped session is gone");
	assert.equal(ack.sessions.some(x => x.id === p0.id), true);

	// the detached socket collects nothing more from the table it left: the
	// hand's next log lines ride the room, and the zombie would hear them
	let eventsBefore = p1.events.length;
	ack = await p0.emit("chat", { text: "anyone there?" });
	assert.equal(ack.ok, true);
	await sleep(50);
	assert.equal(p1.events.length, eventsBefore, "the detached socket hears no more of the table");

	// and the dropped session leaves the column at once
	await p0.playersUntil(l => !l.some(p => p.id === p1.id), "the dropped session leaves the column");

	// a disconnected seat shows its grace countdown — and ends on demand:
	// p0's end empties the home room, and the room stays — the home table
	// is never gone; the ended seat's session drops with the grace
	p0.socket.disconnect();
	let held = null;
	for(let i = 0; i < 20 && !held; i++) {
		await sleep(20);
		ack = await admin.emit("adminSessions", {});
		held = ack.sessions.find(x => x.id === p0.id);
	}
	assert.ok(held && held.connected === false, "the seat reads as disconnected");
	assert.ok(held.graceLeftMs > 0 && held.graceLeftMs <= 30000, "the grace countdown runs: " + held.graceLeftMs);

	ack = await admin.emit("adminEndSession", { playerId: p0.id });
	assert.equal(ack.ok, true);

	ack = await admin.emit("adminTables", {});
	let emptied = ack.tables.find(x => x.name === "House Table");
	assert.ok(emptied, "the home room survives the last end");
	assert.equal(emptied.players, 0);
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === p0.id), false, "the ended seat's session is dropped, grace and all");

	// refusals
	ack = await admin.emit("adminSitOut", { playerId: "nobody" });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminBroadcast", { text: "   " });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminStartTable", { name: "Nowhere" });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminCloseTable", {});
	assert.equal(ack.code, "bad-payload");

	// sign-out: the socket loses the gate
	ack = await admin.emit("adminLogout", {});
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminRoster", {});
	assert.equal(ack.code, "not-admin");
});

test("admin: kick takes a player off the table and steps the window back to the lobby", async t => {
	let srv = await boot({ startMs: 60000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the mid-hand kick: p1 posted the big blind, and the kick turns it to
	// dead money on the way out — the leave path's own cash-out and repair
	ack = await admin.emit("adminStartTable", { name: "House Table" });
	assert.equal(ack.ok, true);
	await p0.until(s => s.status === "inhand", "the hand runs");

	ack = await admin.emit("adminKick", { playerId: p1.id });
	assert.deepEqual(ack, { ok: true, name: "Player1" });
	assert.ok(p0.events.some(e => /The admin kicks Player1/.test(e.text)), "the kick is attributed");

	// the window is pushed the kick — the signal that steps it back to the
	// lobby on its side
	let pushed = () => p1.errors.some(e => e.code === "kicked");
	let waited = Date.now() + 3000;
	while(!pushed() && Date.now() < waited) await sleep(20);
	assert.ok(pushed(), "the kicked window is told");

	// the registry rides the kick's own push, the leave path's own rule: the
	// connected players' column loses the kicked window at once, and the
	// table's row counts the seats that remain
	let list = await p0.playersUntil(l => !l.some(p => p.id === p1.id), "the kicked window leaves the column");
	assert.ok(list.some(p => p.id === p0.id), "the keeper stays");
	await p0.tablesUntil(l => {
		let home = l.find(x => x.name === "House Table");
		return home && home.players === 1;
	}, "the row counts the seats left");

	// the seat goes from the table, and the hand resolves around it: the
	// wagers just turned into dead money are the pot, and the lone seat wins
	// it uncontested
	await p0.until(s => s.players.every(p => p.id !== p1.id), "the mid-hand seat");
	assert.ok(p0.events.some(e => /Player1 leaves the table mid-hand/.test(e.text)), "the stand is logged");
	assert.ok(p0.events.some(e => /Player0 wins 35 chips/.test(e.text)), "the dead money resolves to the lone seat");

	// the session went with it, grace and all
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === p1.id), false, "the kicked session is gone");
	assert.equal(ack.sessions.some(x => x.id === p0.id), true);

	// the socket left the table's room with its session
	let sock = srv.io.sockets.sockets.get(p1.socket.id);
	assert.ok(sock && !sock.rooms.has("table:House Table"), "the kicked socket is out of the room");

	// the hand resolves and the room waits again — the pot rides the lone
	// seat's stack, on the felt and nowhere else — and then the last seat's
	// kick empties it: the room survives the stand, seatless, on offer — a
	// room outlives its players. The kicks and the pot ride no ledger: only
	// the admin's own chip changes do
	await p0.until(s => s.status === "waiting" && s.players.find(p => p.id === p0.id).chips === 1025, "the hand resolves");
	ack = await admin.emit("adminLedger", {});
	assert.deepEqual(ack.ledger, [], "the game's own chip movements note nothing");
	ack = await admin.emit("adminKick", { playerId: p0.id });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminTables", {});
	let home = ack.tables.find(x => x.name === "House Table");
	assert.ok(home, "the home room survives the last kick");
	assert.equal(home.players, 0);

	// a watcher's kick: the seatless session detaches the same way — out of
	// the room, pushed the kick — and the empty table stays on offer
	ack = await admin.emit("adminCreateTable", { name: "Ghost Table" });
	assert.equal(ack.ok, true);
	let cat = await makePlayer(srv, "Cat");
	t.after(() => cat.socket.disconnect());
	ack = await cat.emit("join", { name: "Cat", tableName: "Ghost Table", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	await cat.until(x => x.table === "Ghost Table", "the watcher settles");

	ack = await admin.emit("adminKick", { playerId: cat.id });
	assert.deepEqual(ack, { ok: true, name: "Cat" });
	waited = Date.now() + 3000;
	while(!cat.errors.some(e => e.code === "kicked") && Date.now() < waited) await sleep(20);
	assert.ok(cat.errors.some(e => e.code === "kicked"), "the watcher's window is told");
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === cat.id), false, "the watcher's session is gone");
	// and the column loses the kicked watcher the same way — the registry's
	// push rides the seatless detach too
	await p0.playersUntil(l => !l.some(p => p.id === cat.id), "the kicked watcher leaves the column");
	ack = await admin.emit("adminTables", {});
	assert.ok(ack.tables.some(x => x.name === "Ghost Table"), "the empty table stays on offer");

	// refusals
	ack = await admin.emit("adminKick", { playerId: "nobody" });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminKick", {});
	assert.equal(ack.code, "bad-payload");
});

test("admin: createTable opens a configured table, deleteTable sweeps its players", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ admin ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the create: name, blinds, schedule, and trigger — one payload
	ack = await admin.emit("adminCreateTable", { name: "  High Rollers  ", smallBlind: 25, bigBlind: 50, levels: "10/25, 20/40, 30/60", escalation: { unit: "rounds", every: 2 } });
	assert.equal(ack.ok, true);
	assert.equal(ack.name, "High Rollers", "the name is trimmed");

	ack = await admin.emit("adminTables", {});
	let row = ack.tables.find(x => x.name === "High Rollers");
	assert.ok(row, "the table is on offer");
	assert.equal(row.sb + "/" + row.bb, "10/25", "the schedule's first pair opens it, not the bare blinds");
	assert.equal(row.escalation.level, 0);
	assert.equal(row.escalation.next.hand, 3);
	assert.equal(row.default, false, "the create line's table carries no default flag");

	// the refusals
	ack = await admin.emit("adminCreateTable", { name: "High Rollers" });
	assert.equal(ack.code, "exists");
	ack = await admin.emit("adminCreateTable", { name: "House Table" });
	assert.equal(ack.code, "exists", "a second birth of the home table is refused");
	ack = await admin.emit("adminCreateTable", {});
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "X", levels: "nope" });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "X", escalation: { unit: "hours", every: 1 } });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminDeleteTable", { name: "Nowhere" });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminDeleteTable", { name: "House Table" });
	assert.equal(ack.code, "home", "the home table refuses the delete");
	ack = await admin.emit("adminDeleteTable", {});
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.some(x => x.name === "X"), false, "the refused creates left nothing behind");

	// players take seats at the created table; the delete sweeps them out
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");
	t.after(() => shutdown(srv, [ p0, p1 ]));

	ack = await p0.emit("join", { name: "Player0", tableName: "High Rollers", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.emit("join", { name: "Player1", tableName: "High Rollers", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p1.seated();

	// the not-empty refusal rides a seated non-home table — the home table's
	// own refusals answer "home" whatever it holds
	ack = await admin.emit("adminCloseTable", { name: "High Rollers" });
	assert.equal(ack.code, "not-empty");

	ack = await admin.emit("adminDeleteTable", { name: "High Rollers" });
	assert.equal(ack.ok, true);
	assert.equal(ack.players, 2);

	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.some(x => x.name === "High Rollers"), false, "the table is gone");
	assert.equal(ack.tables.find(x => x.name === "House Table").home, true, "the home table stays on offer");
	ack = await admin.emit("adminSessions", {});
	assert.equal(ack.sessions.some(x => x.id === p0.id || x.id === p1.id), false, "the seated sessions went with it");

	// the swept players' windows are told, and step back to the lobby
	for(let i = 0; i < 50 && !(p0.errors.length && p1.errors.length); i++) await sleep(10);
	assert.ok(p0.errors.some(e => e.code === "table-gone"), "p0's window is told");
	assert.ok(p1.errors.some(e => e.code === "table-gone"), "p1's window is told");
});

test("end-session: the last seated player's end leaves the home room intact", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		spec = await makePlayer(srv, "Watcher"),
		admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, spec, admin ]));

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await spec.emit("join", { name: "Watcher", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	await spec.until(x => x.spectator === true, "the watcher settles");

	await admin.emit("adminLogin", { password: "s3cret" });

	// the admin ends the last seated player's session at the home table: the
	// room empties, but the guarded remove spares it — the sessions stay bound,
	// no table-gone is owed, and the registry still offers the room
	ack = await admin.emit("adminEndSession", { playerId: p0.id });
	assert.equal(ack.ok, true);

	assert.ok(srv.sessions.get(p0.id), "the ender keeps their session");
	assert.ok(srv.sessions.get(spec.id), "the spectator's session stays");
	ack = await admin.emit("adminTables", {});
	let home = ack.tables.find(x => x.name === "House Table");
	assert.ok(home, "the home room is still on offer");
	assert.equal(home.players, 0);
	await sleep(60);
	assert.ok(!p0.errors.some(e => e.code === "table-gone"), "no window is pushed table-gone");
	assert.ok(!spec.errors.some(e => e.code === "table-gone"));

	// the ender's seat is gone but the socket stays bound to the spared room,
	// and the re-seat resumes the same room — no rebuild, no step back to the
	// lobby
	await p0.until(x => x.you === null, "the ender's seatless view");
	ack = await p0.join();
	assert.equal(ack.ok, true);
	let s = await p0.until(x => x.you && x.you.seat >= 0, "the re-seat");
	assert.ok(p0.events.some(e => /Player0 joins and takes a seat/.test(e.text)), "the rejoin re-seats");
	assert.equal(s.players.find(p => p.id === p0.id).chips, 1000, "the rejoin re-buys at the default");

	// the watcher never left the room, so it hears the re-seat in it — on
	// its own socket, a beat behind the ender's state push, so wait it out
	let heard = () => spec.events.some(e => /Player0 joins and takes a seat/.test(e.text)),
		waited = Date.now() + 1000;
	while(!heard() && Date.now() < waited) await sleep(20);
	assert.ok(heard(), "the watcher hears the re-seat in the room that never went");
});

test("end-session: a non-home room emptied by its last end stays, sessions and all", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		spec = await makePlayer(srv, "Watcher"),
		admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, spec, admin ]));

	// the table is born from the lobby's create — a join never opens one
	srv.lobby.createTable("High Table");
	let ack = await p0.emit("join", { name: "Player0", tableName: "High Table", accountPassword: PW });
	assert.equal(ack.ok, true);
	await p0.until(x => x.table === "High Table" && x.you && x.you.seat >= 0, "p0 seated");
	ack = await spec.emit("join", { name: "Watcher", tableName: "High Table", spectator: true, accountPassword: PW });
	assert.equal(ack.ok, true);
	await spec.until(x => x.spectator === true, "the watcher settles");

	await admin.emit("adminLogin", { password: "s3cret" });

	// the admin ends the last seated player's session: the standUp empties
	// the non-home room, and the room stays — a room outlives its players,
	// and only the admin's close and delete take a room down. The sessions
	// stay bound: the ender's window takes the spectator's view, the watcher
	// keeps watching, and no table-gone is owed
	ack = await admin.emit("adminEndSession", { playerId: p0.id });
	assert.equal(ack.ok, true);
	assert.ok(srv.sessions.get(p0.id), "the ender keeps their session");
	assert.ok(srv.sessions.get(spec.id), "the spectator's session stays");
	ack = await admin.emit("adminTables", {});
	let high = ack.tables.find(x => x.name === "High Table");
	assert.ok(high, "the emptied table stays on offer");
	assert.equal(high.players, 0);

	await sleep(60);
	assert.ok(!p0.errors.some(e => e.code === "table-gone"), "no window is pushed table-gone");
	assert.ok(!spec.errors.some(e => e.code === "table-gone"));

	// the ender's seat is gone but the socket stays bound to the room, and
	// the rejoin — the client's own resume, carrying the table it holds —
	// re-seats in the same room: no rebuild, no step back to the lobby, the
	// watcher hearing the re-seat in the room that never went
	await p0.until(x => x.you === null, "the ender's seatless view");
	ack = await p0.joinTable("High Table");
	assert.equal(ack.ok, true);
	let s = await p0.until(x => x.you && x.you.seat >= 0, "the re-seat");
	assert.ok(p0.events.some(e => /Player0 joins and takes a seat/.test(e.text)), "the rejoin re-seats");
	assert.equal(s.players.find(p => p.id === p0.id).chips, 1000, "the rejoin re-buys at the default");

	let heard = () => spec.events.some(e => /Player0 joins and takes a seat/.test(e.text)),
		waited = Date.now() + 1000;
	while(!heard() && Date.now() < waited) await sleep(20);
	assert.ok(heard(), "the watcher hears the re-seat in the room that never went");
});

test("disconnect: a session bound to a vanished room leaves no ghost in the registry", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ p0, admin ]));

	// the socket must be up for its id to be real
	await new Promise(res => { if(p0.socket.connected) res(); else p0.socket.once("connect", res); });

	// the roomless binding, grown directly: the lobby's own paths now sweep
	// a vanished room's sessions out (Lobby.remove), but the disconnect
	// handler's cleanup is the last line of defence for any future one that
	// detaches a room — a session pointing at a table that does not exist
	// must go on disconnect, not sit in the registry forever
	srv.sessions.bind("ghost", "Ghost", p0.socket.id, "Nowhere", "player");

	await admin.emit("adminLogin", { password: "s3cret" });
	p0.socket.disconnect();
	let gone = false;
	for(let i = 0; i < 50 && !gone; i++) {
		await sleep(10);
		gone = srv.sessions.get("ghost") === undefined;
	}
	assert.ok(gone, "the roomless disconnect deletes the session");

	// the admin's view agrees: the registry is clean
	let ack = await admin.emit("adminSessions", {});
	assert.equal(ack.ok, true);
	assert.equal(ack.sessions.length, 0, "no ghosts in the sessions view");
});

test("admin: the ledger view lists every admin chip change, newest first", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	// the admin page's socket: it never joins a table, it just signs in
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	// gated like the rest of the toolkit
	ack = await admin.emit("adminLedger", {});
	assert.equal(ack.code, "not-admin");
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the file starts with no history: the ledger reads empty
	ack = await admin.emit("adminLedger", {});
	assert.deepEqual(ack, { ok: true, ledger: [] });

	// the edits ride the ledger, each carrying the name the change was
	// made under and the balance before and after
	ack = await admin.emit("adminSetBalance", { playerId: p0.id, balance: 2500 });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminSetBalance", { playerId: p1.id, balance: 400 });
	assert.equal(ack.ok, true);

	// a sitting-out seat's edit rides it the same — the bank answers the
	// account, the seat or no seat
	ack = await admin.emit("adminSitOut", { playerId: p1.id });
	assert.deepEqual(ack, { ok: true, name: "Player1" });
	ack = await admin.emit("adminSetBalance", { playerId: p1.id, balance: 700 });
	assert.equal(ack.ok, true);

	// the same value again is no change — nothing new on the ledger
	ack = await admin.emit("adminSetBalance", { playerId: p1.id, balance: 700 });
	assert.equal(ack.ok, true);

	ack = await admin.emit("adminLedger", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.ledger.map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [
		[ p1.id, "bank", "Player1", 400, 700 ],
		[ p1.id, "bank", "Player1", 0, 400 ],
		[ p0.id, "bank", "Player0", 0, 2500 ]
	]);
	assert.ok(ack.ledger.every(e => isFinite(e.at) && e.at > 0), "every note carries its time");

	// the ledger rides the file: the flush landed whole, oldest first, and
	// the side file never lingers
	let file = JSON.parse(fs.readFileSync(srv.ledger.filePath, "utf8"));
	assert.deepEqual(file.ledger.map(e => [ e.playerId, e.from, e.to ]), [
		[ p0.id, 0, 2500 ],
		[ p1.id, 0, 400 ],
		[ p1.id, 400, 700 ]
	]);
	assert.equal(fs.existsSync(srv.ledger.filePath + ".tmp"), false, "the side file renamed into place");
});

test("admin: the bank view lists every account's off-table balance", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();

	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	// gated like the rest of the toolkit
	ack = await admin.emit("adminBank", {});
	assert.equal(ack.code, "not-admin");
	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// one row per account, by name: the seated player's balance is the
	// fresh grant's, minus the full buy-in the seat took
	ack = await admin.emit("adminBank", {});
	assert.equal(ack.ok, true);
	assert.deepEqual(ack.bank, [ { id: p0.id, name: "Player0", balance: 0 } ],
		"the seat's buy-in debited the grant to nothing");

	// the second joiner rides it, and a leave cashes the untouched stack
	// back into the balance
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();
	ack = await admin.emit("adminBank", {});
	assert.deepEqual(ack.bank, [
		{ id: p0.id, name: "Player0", balance: 0 },
		{ id: p1.id, name: "Player1", balance: 0 }
	], "the rows read by name");

	ack = await p1.emit("leave", {});
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminBank", {});
	assert.deepEqual(ack.bank, [
		{ id: p0.id, name: "Player0", balance: 0 },
		{ id: p1.id, name: "Player1", balance: 1000 }
	], "the untouched stack rode back on the leave");
});

test("replay: a settled hand rides the history — adminHistory and adminReplayHand over the wire", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1");

	let ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();

	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	// gated like the rest of the toolkit
	ack = await admin.emit("adminHistory", {});
	assert.equal(ack.code, "not-admin");
	ack = await admin.emit("adminHistoryHand", { table: "House Table", round: 1 });
	assert.equal(ack.code, "not-admin");
	ack = await admin.emit("adminReplayHand", { table: "House Table", round: 1 });
	assert.equal(ack.code, "not-admin");

	ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the file starts empty
	ack = await admin.emit("adminHistory", {});
	assert.deepEqual(ack, { ok: true, hands: [] });
	assert.equal(fs.existsSync(srv.history.filePath), false, "no hand has settled yet");

	// the hand plays out: dealer start, all-call to the river
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(s => s.status === "inhand", "the hand runs");
	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");

	// the settled hand rides the history, trimmed for the wire: the display
	// round, the table, the seed, the players' names, the board, the winners,
	// the rank, the pots' amounts — and none of the replay's fuel
	ack = await admin.emit("adminHistory", {});
	assert.equal(ack.ok, true);
	assert.equal(ack.hands.length, 1);
	let hand = ack.hands[0];
	assert.equal(hand.table, "House Table");
	assert.equal(hand.round, 1);
	assert.ok(isFinite(hand.seed), "the room's seed rides the entry");
	assert.deepEqual(hand.players, [ "Player0", "Player1" ]);
	assert.equal(hand.board.length, 5, "the board ran out");
	assert.deepEqual(hand.winners, s.result.winners);
	assert.equal(hand.rank, s.result.rank);
	assert.deepEqual(hand.pots, s.result.pots.map(p => p.amount));
	assert.ok(isFinite(hand.at) && hand.at > 0, "the entry carries its time");
	assert.equal("deck" in hand, false, "the deck never rides the wire");
	assert.equal("state" in hand, false, "nor the stream state");
	assert.equal("events" in hand, false, "nor the event stream");

	// the verify-replay: the record's hand re-run on a fresh table comes back
	// the way it settled
	ack = await admin.emit("adminReplayHand", { table: "House Table", round: 1 });
	assert.equal(ack.ok, true);
	assert.equal(ack.match, true, "board, hands, winners, and pots reproduce");
	assert.deepEqual(ack.board, s.result.board);
	assert.deepEqual(ack.winners, s.result.winners);
	assert.deepEqual(ack.pots, s.result.pots);

	// the file on disk carries the entry whole — the replay's fuel included
	let file = JSON.parse(fs.readFileSync(srv.history.filePath, "utf8"));
	assert.equal(file.history.length, 1);
	let rec = file.history[0];
	assert.equal(rec.table, "House Table");
	assert.equal(rec.round, 1);
	assert.equal(rec.deck.length, 52, "the deck at the hand's start");
	assert.ok(isFinite(rec.state), "the stream state at the hand's start");
	assert.deepEqual(rec.roster.map(r => [ r.id, r.name ]), [ [ p0.id, "Player0" ], [ p1.id, "Player1" ] ]);
	assert.ok(Array.isArray(rec.events) && rec.events.length >= 3, "the event stream carries the hand");
	assert.ok(rec.result && rec.result.board.length === 5, "the settled result");

	// the viewer's fuel over the wire: the hand re-run into its steps — the
	// deal first, the blinds riding its wagers, and the settled step's board
	// the way the hand ended. The replay's fuel (the deck, the stream state)
	// stays off the viewer's copy
	ack = await admin.emit("adminHistoryHand", { table: "House Table", round: 1 });
	assert.equal(ack.ok, true);
	assert.equal(ack.table, "House Table");
	assert.equal(ack.round, 1);
	assert.equal(ack.sb, 10);
	assert.equal(ack.bb, 25);
	assert.deepEqual(ack.roster.map(r => [ r.id, r.name ]), [ [ p0.id, "Player0" ], [ p1.id, "Player1" ] ]);
	assert.equal(ack.steps.length, rec.events.length + 1, "the deal plus one step per event");
	assert.equal(ack.steps[0].event, null);
	assert.equal(ack.steps[0].stage, 1);
	assert.deepEqual(ack.steps[0].board, []);
	let lastStep = ack.steps[ack.steps.length - 1];
	assert.equal(lastStep.over, true);
	assert.deepEqual(lastStep.board, s.result.board);
	assert.deepEqual(ack.result, s.result);
	assert.equal("deck" in ack, false, "the deck never rides the viewer's copy");

	// refusals: an unknown table, a hand that never settled, a payload
	// without its parts
	ack = await admin.emit("adminHistory", { table: "Nowhere" });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminHistoryHand", { table: "Nowhere", round: 1 });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminHistoryHand", { table: "House Table" });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminReplayHand", { table: "House Table", round: 99 });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminReplayHand", { table: "Nowhere", round: 1 });
	assert.equal(ack.code, "not-found");
	ack = await admin.emit("adminReplayHand", { table: "House Table" });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminReplayHand", {});
	assert.equal(ack.code, "bad-payload");
});

test("replay: the admin's seed — two same-seed tables deal identically, and the seed rides the admin's view alone", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ admin ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// the two tables, one seed each — the same word the create line takes
	ack = await admin.emit("adminCreateTable", { name: "One", seed: 777 });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminCreateTable", { name: "Two", seed: 777 });
	assert.equal(ack.ok, true);

	// the same roster at each: the same names in the same seat order, fresh
	// buttons and all — the deal has nothing left to differ on but the seed.
	// The second table's pair rides another password: the harness password
	// here would derive p0's and p1's ids, and each would replace its
	// namesake's session instead of joining beside it
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		p2 = await makePlayer(srv, "Player0", "pw2"),
		p3 = await makePlayer(srv, "Player1", "pw2");
	t.after(() => shutdown(srv, [ p0, p1, p2, p3 ]));

	for(let [ p, name, table ] of [ [ p0, "Player0", "One" ], [ p1, "Player1", "One" ], [ p2, "Player0", "Two" ], [ p3, "Player1", "Two" ] ]) {
		ack = await p.emit("join", { name: name, tableName: table, accountPassword: p.password });
		assert.equal(ack.ok, true, p.name + " joins " + table);
		await p.until(x => x.table === table && x.you && x.you.seat >= 0, p.name + " seated");
	}

	// the seed rides the admin's table view: the create's rows carry it, and
	// the home table's random one is a number too
	ack = await admin.emit("adminTables", {});
	let one = ack.tables.find(x => x.name === "One"),
		two = ack.tables.find(x => x.name === "Two"),
		home = ack.tables.find(x => x.name === "House Table");
	assert.equal(one.seed, 777);
	assert.equal(two.seed, 777);
	assert.ok(isFinite(home.seed), "the home table is born seeded, its random seed and all");

	// …and the public registry never does: a public seed would leak future
	// deals. The joins' pushes are in hand by now
	let publicRow = p0.latestTables().find(x => x.name === "One");
	assert.ok(publicRow, "the public registry carries the table");
	assert.equal("seed" in publicRow, false, "the public row carries no seed");

	// the force-starts deal the same first hands: same seed, same roster,
	// same seat order — the shuffle has nothing left to differ on
	ack = await admin.emit("adminStartTable", { name: "One" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminStartTable", { name: "Two" });
	assert.equal(ack.ok, true);
	let s1 = await p0.until(x => x.status === "inhand", "One deals"),
		s2 = await p2.until(x => x.status === "inhand", "Two deals");
	assert.deepEqual(s1.you.hand, s2.you.hand, "the dealers' hole cards match");
	assert.deepEqual(s1.players.map(p => p.name), [ "Player0", "Player1" ]);
	assert.deepEqual(s2.players.map(p => p.name), [ "Player0", "Player1" ], "the same roster, the same seat order — by name, the intent");
	// the other seats see their own identical hands through their own views
	assert.deepEqual(s1.players.find(p => p.id === p1.id).hand, null);
	let s3 = await p1.until(x => x.status === "inhand" && x.players.find(p => p.id === p1.id).hand, "One's second seat");
	let s4 = await p3.until(x => x.status === "inhand" && x.players.find(p => p.id === p3.id).hand, "Two's second seat");
	assert.deepEqual(s3.players.find(p => p.id === p1.id).hand, s4.players.find(p => p.id === p3.id).hand, "the second seats' hole cards match");

	// the seed's refusals: a whole uint32 or nothing — the admin's word
	// deserves the error, the levels' own rule, and a refused payload leaves
	// no table behind
	ack = await admin.emit("adminCreateTable", { name: "X", seed: -1 });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "X", seed: 1.5 });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "X", seed: "7" });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "X", seed: 0x100000000 });
	assert.equal(ack.code, "bad-payload");
	ack = await admin.emit("adminCreateTable", { name: "Zero", seed: 0 });
	assert.equal(ack.ok, true, "zero is a whole uint32");
	ack = await admin.emit("adminTables", {});
	assert.equal(ack.tables.some(x => x.name === "X"), false, "the refused creates left nothing behind");
	assert.equal(ack.tables.find(x => x.name === "Zero").seed, 0);
});

test("pair: the pair is the account — the id derives, and nothing is stored", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 5000 }, undefined, "s3cret");
	let admin = await makePlayer(srv, "Adm");
	t.after(() => shutdown(srv, [ admin ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminCreateTable", { name: "Other" });
	assert.equal(ack.ok, true);

	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		spec = await makePlayer(srv, "Watcher"),
		num = await makePlayer(srv, "Numeric");
	t.after(() => shutdown(srv, [ p0, p1, spec, num ]));

	// the pair's presence is the payload's validity: a missing password (or
	// name) answers the bad-payload, and an over-cap one with it
	ack = await p0.emit("join", { name: "Player0" });
	assert.equal(ack.ok, false);
	assert.equal(ack.code, "bad-payload");
	ack = await p0.emit("join", { accountPassword: PW });
	assert.equal(ack.code, "bad-payload");
	ack = await p0.emit("join", { name: "Player0", accountPassword: "x".repeat(65) });
	assert.equal(ack.code, "bad-payload", "the password's cap is the table's, 64");

	// the id is the pair's sha256: the ack answers what the test's own
	// implementation of the formula derives — the formula pinned, not trusted
	ack = await p0.emit("join", { name: "Player0", accountPassword: PW });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Player0", PW), "the join's id is the pair's sha256");
	await p0.seated();

	// the same pair re-joining answers the same id — the pair is the account,
	// and the rejoin is a resume, not a stranger
	ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Player0", PW), "the same pair is the same id");

	// a numeric password rides as its String — never truncated
	ack = await num.emit("join", { name: "Numeric", accountPassword: 4321 });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Numeric", "4321"), "the numeric password rides as its String");

	// a wrong password isn't wrong — it's another account: a different id
	// under the same name, refused where the name sits and seated where it
	// does not
	ack = await p1.emit("join", { name: "Player0", accountPassword: "pw2" });
	assert.equal(ack.code, "name-taken", "the second account under a seated name is refused");
	ack = await p1.emit("join", { name: "Player0", accountPassword: "pw2", tableName: "Other" });
	assert.equal(ack.ok, true, "the other table holds the other account under the same name");
	assert.equal(ack.id, accountId("Player0", "pw2"), "the other password derives the other id");
	await p1.seated();

	// the spectator's pair: the watch rides one like any seat
	ack = await spec.emit("join", { name: "Watcher", accountPassword: PW, spectator: true });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Watcher", PW), "the watch carries the pair too");

	// the browse's id and figure: the pair rides the payload, and the ack
	// answers the derived id beside the bank's figure
	ack = await p1.emit("listTables", { name: "Player0", accountPassword: "pw2" });
	assert.equal(ack.ok, true);
	assert.equal(ack.id, accountId("Player0", "pw2"), "the browse's id is the pair's sha256");
	assert.equal(ack.bank, 0, "the account's figure is its own — the buy-in emptied the grant");

	// the anonymous browse answers nulls — the server cannot know who asks
	ack = await p1.emit("listTables", {});
	assert.equal(ack.ok, true);
	assert.equal(ack.id, null);
	assert.equal(ack.bank, null);
});

// ---------------------------------------------------------------- the bank

test("bank: the join's buy-in, the browse's figure, and the leave's cash-out ride the wire", async t => {
	let srv = await boot({ startMs: 60000 });
	let p0 = await makePlayer(srv, "Player0");
	t.after(() => shutdown(srv, [ p0 ]));

	// the fresh join's ack carries the figure: the grant opened at the
	// buy-in, and the seat's buy-in emptied it
	let ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the seat's buy-in emptied the fresh grant");
	await p0.seated();
	assert.equal(srv.lobby.get("House Table").table.getPlayer(p0.id).chips, 1000, "the seat opened at the buy-in");

	// the browse's figure: a socket that never joined can still ask, by the
	// pair the page holds — the read's lazy grant opens at the buy-in, and
	// the ack carries the pair's derived id
	let browser = connect("http://localhost:" + srv.port, { transports: [ "websocket" ], forceNew: true });
	t.after(() => browser.disconnect());
	let list = await new Promise((resolve, reject) => {
		let timer = setTimeout(() => reject(new Error("timeout waiting for the listTables ack")), 3000);
		browser.emit("listTables", { name: "Browser", accountPassword: "pw9" }, ack2 => { clearTimeout(timer); resolve(ack2); });
	});
	assert.equal(list.ok, true);
	assert.equal(list.id, accountId("Browser", "pw9"), "the browse answers the pair's derived id");
	assert.equal(list.bank, 1000, "the fresh browser's figure is the grant");
	assert.equal(srv.bank.balanceOf(accountId("Browser", "pw9")), 1000, "and the read opened the entry");

	// an unnamed browse reads without a figure — the server cannot know who asks
	let anon = await new Promise((resolve, reject) => {
		let timer = setTimeout(() => reject(new Error("timeout waiting for the listTables ack")), 3000);
		browser.emit("listTables", {}, ack2 => { clearTimeout(timer); resolve(ack2); });
	});
	assert.equal(anon.ok, true);
	assert.equal(anon.bank, null, "the unnamed browse carries no figure");
	assert.equal(anon.id, null, "and no id");

	// the leave's credit: a ground-down stack cashes out onto the entry
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 250;
	ack = await p0.emit("leave", {});
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 250, "the leave's cash-out rides the ack");

	// the rejoin seats the partial balance: min(balance, buy-in), and the
	// bank empties behind the seat
	ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 0, "the partial buy-in emptied the bank");
	let s = await p0.seated();
	assert.equal(s.players.find(p => p.id === p0.id).chips, 250, "the seat opened at the partial 250");

	// the join's own chips: the lobby's prompt rides the payload — a fresh
	// seat opens at the ask, a resume carries no buy-in, and a junk ask is a
	// refused payload rather than a silent default
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 600; // the seat's knob, for a legible cash-out
	ack = await p0.emit("leave", {});
	assert.equal(ack.bank, 600, "the drifted stack banked whole");
	ack = await p0.emit("join", { name: "Player0", accountPassword: PW, chips: 250 });
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 350, "the seat opened at the 250 ask, the balance riding behind it");
	let asked = await p0.seated();
	assert.equal(asked.players.find(p => p.id === p0.id).chips, 250, "the seat carries the ask");
	ack = await p0.emit("join", { name: "Player0", accountPassword: PW, chips: 9999 });
	assert.equal(ack.ok, true, "the resume rides no buy-in");
	assert.equal(ack.bank, 350, "the held seat keeps its stack");
	ack = await p0.emit("join", { name: "Player0", accountPassword: PW, chips: 1.5 });
	assert.equal(ack.code, "bad-payload", "the junk ask is refused");
	ack = await p0.emit("join", { name: "Player0", accountPassword: PW, chips: -5 });
	assert.equal(ack.code, "bad-payload", "so is the negative");
});

test("bank: a table move cashes out and buys in — the net rides one join", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let [ p0, p1 ] = await joinAll(srv, 2);
	let admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminCreateTable", { name: "High" });
	assert.equal(ack.ok, true);

	// drift the stacks so the move's net is legible: p0 sits on 400 — the
	// seat's own knob, the bank being off-table money's home
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 400;
	assert.equal(srv.bank.balanceOf(p0.id), 0, "the drift touched the stack, not the bank");

	// the move: the old seat's cash-out and the new seat's buy-in happen
	// inside the one join — the credit rides straight back in
	let moved = await p0.joinTable("High");
	assert.equal(moved.ok, true);
	assert.equal(moved.bank, 0, "the cashed-out 400 rode straight back into the new seat's buy-in");
	let s = await p0.until(x => x.table === "High" && x.you && x.you.seat >= 0, "p0 at High");
	assert.equal(s.players.find(p => p.id === p0.id).chips, 400, "the new seat opened at the cashed-out 400");
	assert.equal(srv.bank.balanceOf(p1.id), 0, "the player left behind never moved");

	// the delete's walk: the room goes with its players, and their stacks
	// cash out rather than vanish uncredited. Both seats sit at High by now —
	// the moves carried them
	let movedP1 = await p1.joinTable("High");
	assert.equal(movedP1.ok, true);
	srv.lobby.get("High").table.getPlayer(p1.id).chips = 300;
	ack = await admin.emit("adminDeleteTable", { name: "High" });
	assert.equal(ack.ok, true, "the deleted table held players");
	assert.equal(srv.bank.balanceOf(p0.id), 400, "the deleted room cashed its seated stack out");
	assert.equal(srv.bank.balanceOf(p1.id), 300, "and the seat beside it, to the chip");
});

test("bank: the reset's two halves — the seated zero, the unseated grant", async t => {
	let srv = await boot({ startMs: 60000 }, undefined, "s3cret");
	let p0 = await makePlayer(srv, "Player0"),
		p1 = await makePlayer(srv, "Player1"),
		admin = await makePlayer(srv, "AdminSocket");
	t.after(() => shutdown(srv, [ p0, p1, admin ]));

	let ack = await admin.emit("adminLogin", { password: "s3cret" });
	assert.equal(ack.ok, true);

	// p1's unseated entry: the seat cashes its buy-in out, and the admin's
	// edit sets the entry outright
	ack = await p1.join();
	assert.equal(ack.ok, true);
	await p1.seated();
	ack = await p1.emit("leave", {});
	assert.equal(ack.bank, 1000, "the untouched buy-in cashes out");
	ack = await admin.emit("adminSetBalance", { playerId: p1.id, balance: 700 });
	assert.equal(ack.ok, true);
	ack = await admin.emit("adminBank", {});
	assert.equal(ack.bank.find(e => e.id === p1.id).balance, 700, "the edited balance rides the bank's view");

	// p0's seated entry with off-table money beside it: the leave banks the
	// drifted 1400, and the rejoin's buy-in takes the default — the
	// fortune rides the entry
	ack = await p0.join();
	assert.equal(ack.ok, true);
	await p0.seated();
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 1400;
	ack = await p0.emit("leave", {});
	assert.equal(ack.bank, 1400, "the drifted stack cashed out whole");
	ack = await p0.join();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 400, "the buy-in took the default; the remainder rides the entry");
	let s = await p0.seated();
	assert.equal(s.players.find(p => p.id === p0.id).chips, 1000, "the seat opened at the buy-in");

	// the drift reads on the felt: the reset has somewhere to take the stack
	srv.lobby.get("House Table").table.getPlayer(p0.id).chips = 640;

	// the reset's two halves move together: p0's seated entry zeroes (its
	// stack rides back to the default beside it) and p1's unseated entry
	// returns to the grant — the system's whole money is players × the
	// default again
	ack = await admin.emit("adminResetAll", {});
	assert.deepEqual(ack, { ok: true, chips: 1000, players: 1, bank: 2 }, "the seated zero and the unseated grant both moved");
	assert.equal(srv.bank.balanceOf(p0.id), 0, "the seated entry zeroes: the stack carries the wealth");
	assert.equal(srv.bank.balanceOf(p1.id), 1000, "the unseated entry returns to the grant");
	s = await p0.until(x => {
		let me = x.players.find(p => p.id === p0.id);
		return me && me.chips === 1000;
	}, "the reset's stack rides the felt");
	assert.equal(s.players.find(p => p.id === p0.id).chips, 1000, "p0's stack rides back to the default");
});

test("bank: conservation across a scripted run — the grants equal the bank plus the stacks", async t => {
	let srv = await boot({ startMs: 5000, turnMs: 2000, resultMs: 500 });
	let [ p0, p1 ] = await joinAll(srv, 2);
	t.after(() => shutdown(srv, [ p0, p1 ]));

	// the first hand runs to a settle, and both windows see it — the
	// snapshots land per socket, and the invariant reads the settled stacks
	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "the first hand");
	await driveToHandOver([ p0, p1 ]);
	await p0.until(x => x.status === "showdown", "the first settle");
	await p1.until(x => x.status === "showdown", "p1 sees the settle");
	let held = p1.latest().players.find(p => p.id === p1.id).chips;

	// the result phase cycles the room back to waiting, and p1 leaves between
	// hands: its stack rides the bank whole — no dead money on a
	// between-hands leave, the invariant's clean shape
	await p0.until(x => x.status === "waiting", "the room cycles back");
	ack = await p1.emit("leave", {});
	assert.equal(ack.bank, held, "the leaver's stack banked whole");

	// a fresh player joins: its grant mints into the money ledger
	let p2 = await makePlayer(srv, "Player2");
	t.after(() => shutdown(srv, [ p2 ]));
	ack = await p2.join();
	assert.equal(ack.ok, true);
	await p2.seated();

	// the second hand runs to a settle at the new pair
	ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "the second hand");
	await driveToHandOver([ p0, p2 ]);
	await p0.until(x => x.status === "showdown", "the second settle");

	// at rest the invariant holds to the chip: grants in (three players, one
	// grant each) equal the bank's balances plus the stacks on the felt
	let house = srv.lobby.get("House Table"),
		stacks = house.table.players.reduce((sum, p) => sum + p.chips, 0),
		balances = [ ...srv.bank.bank.values() ].reduce((sum, e) => sum + e.balance, 0);
	assert.equal(stacks + balances, 3000, "grants = bank + stacks, to the chip");
	assert.equal(srv.bank.bank.size, 3, "the bank carried one entry per player, and no others");
});
