// test/persistence.test.js — chip stacks across server restarts.
//
// Real sockets against booted servers sharing one stacks.json: settled stacks
// survive a restart, newcomers start fresh, mid-hand chips never reach the
// disk, and a corrupted file falls back gracefully.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { io: connect } = require("socket.io-client");
const { start } = require("../server/server.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-stacks-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "stacks.json");
}

async function boot (stacksPath, options) {
	return start({
		port: 0,
		stacksPath: stacksPath,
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

	w.join = () => w.emit("join", { playerId: w.id, name: w.name });
	w.seated = () => w.until(s => s.status === "waiting" && s.you && s.you.seat >= 0, name + " seated");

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

// the settled stacks from the state snapshot, as the file should hold them
function settledOf (state) {
	let settled = {};
	for(let p of state.players) settled[p.id] = p.chips;
	return settled;
}

// the file's settled stacks as an id → chips map, out of the current shape
// ({ stacks: { id: { name, chips } }, ledger })
function fileChips (file) {
	let data = JSON.parse(fs.readFileSync(file, "utf8")),
		out = {};
	for(let [ id, entry ] of Object.entries(data.stacks)) out[id] = entry.chips;
	return out;
}
// ---------------------------------------------------------------- tests

test("persistence: settled stacks survive a server restart", async t => {
	let stacksPath = tempFile(t);
	let srv1 = await boot(stacksPath);
	let [p0, p1] = await joinPlayers(srv1, [ "p0", "p1" ]);

	assert.equal(fs.existsSync(stacksPath), false, "nothing hits the disk until a hand settles");

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");
	assert.equal(s.players.reduce((sum, p) => sum + p.chips, 0), 2000, "chips conserved");

	let settled = settledOf(s);
	assert.deepEqual(fileChips(stacksPath), settled,
		"the settled stacks are on disk the moment the hand ends");

	// the file carries the players' names with their stacks, and the ledger
	// of admin changes rides along (empty until an admin changes anything)
	let file = JSON.parse(fs.readFileSync(stacksPath, "utf8"));
	assert.equal(file.stacks.p0.name, "Player0", "the name rides the settled entry");
	assert.deepEqual(file.ledger, [], "a settled hand notes nothing on the ledger");

	await shutdown(srv1, [ p0, p1 ]);

	// a fresh server on the same file: the players resume where they left off
	let srv2 = await boot(stacksPath);
	let re = await joinPlayers(srv2, [ "p0", "p1" ]);
	t.after(() => shutdown(srv2, re));
	s = re[0].latest();
	for(let p of s.players) {
		assert.equal(p.chips, settled[p.id], p.name + " resumes the persisted stack");
	}

	// a newcomer still starts at the default buy-in
	let p2 = makePlayer(srv2, "p2", "Player2");
	t.after(() => p2.socket.disconnect());
	ack = await p2.join();
	assert.equal(ack.ok, true);
	s = await p2.seated();
	assert.equal(s.players.find(p => p.id === "p2").chips, 1000, "a fresh stack for a new player");
});

test("persistence: a mid-hand shutdown rolls back to the last settled hand", async t => {
	let stacksPath = tempFile(t);
	let srv1 = await boot(stacksPath);
	let [p0, p1] = await joinPlayers(srv1, [ "p0", "p1" ]);

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "first hand starts");

	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");
	let settled = settledOf(s);

	// second hand: the blinds drop the live stacks below the settled values
	s = await p0.until(x => x.status === "waiting", "waiting room again");
	let dealer = findPlayer([ p0, p1 ], s.players[s.button].id);
	ack = await dealer.emit("start", {});
	assert.equal(ack.ok, true);
	s = await p0.until(x => x.status === "inhand", "second hand starts");
	assert.ok(s.players.every(p => p.chips < settled[p.id]), "blinds post mid-hand");

	await shutdown(srv1, [ p0, p1 ]); // the hand dies mid-play

	// restart: the file still holds the first hand's settled stacks
	let srv2 = await boot(stacksPath);
	let re = await joinPlayers(srv2, [ "p0", "p1" ]);
	t.after(() => shutdown(srv2, re));
	s = re[0].latest();
	for(let p of s.players) {
		assert.equal(p.chips, settled[p.id], "no mid-hand chips on disk for " + p.name);
	}
});

test("persistence: a corrupted file starts fresh and rewrites on the next hand", async t => {
	let stacksPath = tempFile(t);
	fs.writeFileSync(stacksPath, "{ broken json !!!");

	let srv = await boot(stacksPath);
	let [p0, p1] = await joinPlayers(srv, [ "p0", "p1" ]);
	t.after(() => shutdown(srv, [ p0, p1 ]));

	let s = p0.latest();
	assert.deepEqual(s.players.map(p => p.chips), [ 1000, 1000 ],
		"a corrupt file falls back to fresh stacks");

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");

	let settled = settledOf(s);
	assert.deepEqual(fileChips(stacksPath), settled,
		"the hand end rewrites the file with valid stacks");
});

test("persistence: the flush lands by rename, leaving no side file behind", async t => {
	let stacksPath = tempFile(t);
	let srv = await boot(stacksPath);
	let [p0, p1] = await joinPlayers(srv, [ "p0", "p1" ]);
	t.after(() => shutdown(srv, [ p0, p1 ]));

	let ack = await p0.emit("start", {});
	assert.equal(ack.ok, true);
	await p0.until(x => x.status === "inhand", "hand starts");

	let s = await driveToHandOver([ p0, p1 ]);
	assert.equal(s.status, "showdown");

	// the settle's flush reaches the path by rename: a crash mid-write costs
	// the flush, not the file — the previous content survives whole, and the
	// side file never lingers
	let settled = settledOf(s);
	assert.deepEqual(fileChips(stacksPath), settled,
		"the settled stacks are on disk, whole");
	assert.equal(fs.existsSync(stacksPath + ".tmp"), false,
		"the side file renamed into place, nothing left behind");
});