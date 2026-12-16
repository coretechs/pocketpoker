// test/client.test.js — client modules under jsdom.
//
// Each test gets a fresh DOM (built from the real html/index.html) and a fresh
// import of the client modules; state.js is shared and reset between tests.
// actions.js's socket is a fake that records emitted intents.

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const HTML = fs.readFileSync(path.join(__dirname, "..", "html", "index.html"), "utf8");

// the fake socket actions.js binds to on first import
const fake = {
	handlers: {},
	sent: [],
	reply: null,   // set by a test to make every emit answer with something else
	lost: false,   // set by a test to make every emit swallow its ack
	on (ev, fn) { fake.handlers[ev] = fn; },
	emit (msg, payload, ack) {
		fake.sent.push({ msg: msg, payload: payload });
		if(ack && !fake.lost) ack(fake.reply || { ok: true });
	}
};
global.io = () => fake;

let loadCount = 0;

// fresh DOM + fresh render.js import (state.js/actions.js stay cached)
async function harness () {
	let dom = new JSDOM(HTML, { url: "http://localhost:8442/" });
	global.window = dom.window;
	global.document = dom.window.document;
	global.localStorage = dom.window.localStorage;
	fake.sent.length = 0;

	let render = await import("../client/render.js?v=" + (++loadCount));
	let state = await import("../client/state.js");
	state.onChange(render.render); // main.js does the same on boot
	return Object.assign({}, render, state, {
		dom: dom,
		S: state.STATE,
		$: id => dom.window.document.getElementById(id),
		local: dom.window.localStorage
	});
}

function reset (S, patch) {
	S.snapshot = null;
	S.log = [];
	S.chat = [];
	S.tables = [];
	S.players = [];
	S.tablePasswords = {};
	S.peek = false;
	S.spectator = false;
	S.serverVersion = null;
	S.serverOffset = 0;
	S.playerId = "you";
	S.playerName = "You";
	// the harness's password: the held pair opens straight through — the
	// resume join on connect rides it, as every visit after the gate does
	S.playerPassword = "pw";
	S.tableName = "House Table";
	S.bank = null;
	S.socketConnected = true;
	Object.assign(S, patch);
}

// ---- snapshot fixtures, shaped like server/lobby.js snapshot() ----

function seat (id, name, extra) {
	return Object.assign({
		id: id, name: name, chips: 1000, wager: 0, total: 0,
		folded: false, allIn: false, connected: true, hand: null
	}, extra);
}

function snap (over) {
	return Object.assign({
		v: 1, table: "House Table", status: "waiting", round: 1, stage: 0,
		sb: 10, bb: 25, escalation: null, button: 0, dealer: "Ada", board: [],
		pot: { inPot: 0, inFront: 0, total: 0 },
		players: [], turn: null, turnEndsAt: null, startsAt: null,
		log: [], result: null, you: null
	}, over);
}

const settle = () => new Promise(r => setTimeout(r, 0));

// ---------------------------------------------------------------- tests

test("state: snapshots, event dedupe, cap, errors, me(), clearSeat", async () => {
	let h = await harness();
	reset(h.S);
	let S = h.S;

	assert.equal(h.me(), null, "no snapshot, nobody");

	let s = snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] });
	s.log = [
		{ at: 1, text: "Hand #1", kind: "hand" },
		{ at: 2, text: "Ada: hi", kind: "chat" }
	];
	h.applyState(s);
	assert.equal(S.snapshot, s);
	assert.equal(S.tableName, "House Table");
	assert.equal(S.log.length, 1, "the game log takes the non-chat tail");
	assert.equal(S.chat.length, 1, "the chat tail rides its own feed");
	assert.equal(h.me().name, "You");

	// the feed keeps what the wire pushes: a duplicated live line lands —
	// the old (at, text) key swallowed it, along with genuine identical
	// lines in the same millisecond. The game log's next snapshot tail
	// reconciles the duplicate away; the chat feed merges across snapshots
	// now (the test below pins it), so its doubled line stays until the
	// cap evicts it
	h.applyEvent({ at: 1, text: "Hand #1", kind: "hand" });
	assert.equal(S.log.length, 2, "the duplicate push lands for now");
	h.applyEvent({ at: 2, text: "Ada checks", kind: "action" });
	h.applyEvent({ at: 2, text: "Ada checks", kind: "action" });
	assert.equal(S.log.length, 4, "two genuine identical lines, one millisecond, both land");
	h.applyState(s);
	assert.equal(S.log.length, 1, "the snapshot's tail reconciles the feed");

	h.applyEvent({ at: 2, text: "Ada: hi", kind: "chat" });
	assert.equal(S.chat.length, 2, "a duplicated chat line lands too — the merge keeps it");

	// each feed caps on its own: sixty chat lines neither fill nor evict
	// the game log, and their own history keeps the newest fifty
	for(let i = 0; i < 60; i++) h.applyEvent({ at: 10 + i, text: "line " + i, kind: "chat" });
	assert.equal(S.chat.length, 50, "chat capped at 50");
	assert.equal(S.chat[49].text, "line 59", "newest kept");
	assert.equal(S.log.length, 1, "the game log rides beside it, untouched");

	h.applyError({ message: "not your turn" });
	let last = S.log[S.log.length - 1];
	assert.equal(last.text, "⚠ not your turn");
	assert.equal(last.kind, "error");

	h.local.setItem("playerName", "You");
	h.clearSeat();
	assert.equal(S.snapshot, null);
	// the login's name stays: leaving a table is not signing out — the gate
	// asked the name once, and the seat's departure does not un-ask it
	assert.equal(S.playerName, "You");
	assert.equal(h.local.getItem("playerName"), "You");
});

test("state: the chat feed merges across snapshots — catch-up, no eviction, per table", async () => {
	let h = await harness();
	reset(h.S);
	let S = h.S;

	// the pane's chat lines survive a snapshot whose tail no longer carries
	// them: game spam in the combined log never evicts the talk — the very
	// thing the feeds' split exists for
	h.applyState(snap({ log: [ { at: 1, text: "Ada: hi", kind: "chat" } ] }));
	assert.equal(S.chat.length, 1, "the first tail rides the chat feed");
	for(let i = 0; i < 40; i++) h.applyEvent({ at: 10 + i, text: "spam " + i, kind: "action" });
	h.applyState(snap({ log: [ { at: 2, text: "Hand #2", kind: "hand" } ] }));
	assert.equal(S.chat.length, 1, "a chat-less tail leaves the pane's chat alone");
	assert.equal(S.chat[0].text, "Ada: hi", "the pane's own line stays");
	assert.equal(S.log.length, 1, "the game log still takes the tail wholesale");

	// the snapshot's chat lines are the catch-up: a line the pane missed
	// joins, one it already carries doesn't double
	h.applyState(snap({ log: [
		{ at: 1, text: "Ada: hi", kind: "chat" },
		{ at: 5, text: "Bob: hey", kind: "chat" }
	] }));
	assert.equal(S.chat.length, 2, "the missed line joins, the carried one doesn't double");
	assert.deepEqual(S.chat.map(e => e.text), [ "Ada: hi", "Bob: hey" ], "in arrival order");

	// a catch-up line older than the pane's newest lands in its place — the
	// feed sorts by arrival, not by which side of the merge it rode
	h.applyState(snap({ log: [ { at: 4, text: "Cy: yo", kind: "chat" } ] }));
	assert.deepEqual(S.chat.map(e => e.text), [ "Ada: hi", "Cy: yo", "Bob: hey" ], "sorted by arrival");

	// the feed is the table's: a move's snapshot starts it over rather than
	// mixing two tables' talk into one window
	h.applyState(snap({ table: "Ghost Table", log: [ { at: 9, text: "Al: welcome", kind: "chat" } ] }));
	assert.deepEqual(S.chat.map(e => e.text), [ "Al: welcome" ], "the move's table starts the feed over");
});

test("hello: a changed server version asks the page to reload", async () => {
	let h = await harness();
	reset(h.S);

	assert.equal(h.applyHello("1.0.0+1"), false, "the first hello only records the version");
	assert.equal(h.S.serverOffset, 0, "a hello without a clock leaves the offset alone");
	assert.equal(h.applyHello("1.0.0+1"), false, "the same version rides along");
	assert.equal(h.applyHello("1.0.0+2"), true, "a new version means the server restarted — reload");
	assert.equal(h.S.serverVersion, "1.0.0+1", "the version that stuck is the page's first hello's");

	// the hello's clock sets the countdown offset — the server's clock minus
	// this page's: a hello two and a half seconds behind the page reads as an
	// offset of about −2500, and the countdowns tick against it
	reset(h.S);
	let before = Date.now();
	assert.equal(h.applyHello("1.0.0+1", before - 2500), false, "the first hello records, clock and all");
	assert.ok(h.S.serverOffset <= -2500 && h.S.serverOffset >= -(Date.now() - before) - 2500,
		"the offset is the server's clock minus the page's: " + h.S.serverOffset);

	reset(h.S);
	assert.equal(h.applyHello("anything"), false, "a fresh page records its first hello, whatever it says");
});

test("hello: the countdowns tick against the page's clock, not the server's", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// the server runs two and a half seconds BEHIND this page: its clock is
	// the page's minus 2500, so the offset (server minus page) reads −2500
	let serverNow = Date.now() - 2500;
	h.applyHello("1.0.0+1", serverNow);
	assert.ok(h.S.serverOffset <= -2500 && h.S.serverOffset >= -2600,
		"the offset is the server's clock minus the page's: " + h.S.serverOffset);

	// the deadlines ride the wire as SERVER epochs, built here in server time:
	// a turn deadline the server reads as "now + 4s" must render 4s out on
	// this page's clock — the skew cancels for durations, and the offset only
	// keeps the absolute epochs honest. (The old sign read it as −0.5s: the
	// correction doubled the skew instead of cancelling it.)
	let endsAt = serverNow + 4000;
	h.applyState(snap({
		status: "inhand", turn: "you", turnEndsAt: endsAt,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();
	let cd = [ ...h.$("playerList").children[0].querySelectorAll("[data-countdown]") ][0];
	assert.ok(cd, "the turn clock rendered");
	let target = Number(cd.dataset.countdown);
	assert.ok(target <= Date.now() + 4000 && target >= Date.now() + 3800,
		"the seat clock counts the offset-corrected deadline: " + (target - Date.now()) + "ms out");

	// the auto-start countdown rides the same correction
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		button: 0, startsAt: serverNow + 5000
	}));
	h.render();
	cd = h.$("statusLine").querySelector("[data-countdown]");
	assert.ok(cd, "the auto-start clock rendered");
	target = Number(cd.dataset.countdown);
	assert.ok(target <= Date.now() + 5000 && target >= Date.now() + 4800,
		"the auto-start clock counts the offset-corrected deadline: " + (target - Date.now()) + "ms out");
});

test("state: a replaced window steps back to the lobby", async () => {
	let h = await harness();
	reset(h.S);
	h.local.setItem("playerName", "You");
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));

	// the replaced push from the server: the ghost view clears…
	h.applyError({ code: "replaced", message: "the player reconnected from another connection" });
	assert.equal(h.S.snapshot, null);
	assert.equal(h.S.tableName, "");
	assert.match(h.S.log[h.S.log.length - 1].text, /steps back to the lobby/);

	// …without touching the stored identity the live window owns
	assert.equal(h.local.getItem("playerName"), "You");
});

test("state: a vanished table steps the window back to the lobby", async () => {
	let h = await harness();
	reset(h.S);
	h.local.setItem("playerName", "You");
	h.local.setItem("tableName", "House Table");
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));

	// the table-gone push — the admin's close or delete took the room
	// down: the frozen view clears and the window steps back the
	// way clearTable does, the name kept and the dead table's name not
	h.applyError({ code: "table-gone", message: "the table closed" });
	assert.equal(h.S.snapshot, null, "the dead table's view clears");
	assert.equal(h.S.tableName, "");
	assert.equal(h.local.getItem("tableName"), null, "the stored table name goes with it");
	assert.equal(h.local.getItem("playerName"), "You", "the name stays");
	assert.match(h.S.log[h.S.log.length - 1].text, /the table closed — back to the lobby/);
});

test("state: a kicked window steps back to the lobby", async () => {
	let h = await harness();
	reset(h.S);
	h.local.setItem("playerName", "You");
	h.local.setItem("tableName", "House Table");
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));

	// the kicked push — the admin's kick took the seat and the session: the
	// view clears and the window steps back the way clearTable does, the
	// name kept and the table's name not. The rejoin stays open — the kick
	// clears the seat, not the door
	h.applyError({ code: "kicked", message: "the admin kicked you from the table" });
	assert.equal(h.S.snapshot, null, "the table's view clears");
	assert.equal(h.S.tableName, "");
	assert.equal(h.local.getItem("tableName"), null, "the stored table name goes with it");
	assert.equal(h.local.getItem("playerName"), "You", "the name stays");
	assert.match(h.S.log[h.S.log.length - 1].text, /the admin kicked you from the table — back to the lobby/);
});

test("reconnect: intents made while the socket is down wait for the resume", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// the socket drops: an action made now waits in the queue instead of
	// riding the socket's own buffer — which flushes on reconnect *before*
	// "connect", into a session still bound to the dead socket id
	h.applyConnection(false);
	h.$("chatInput").value = "hold that";
	h.$("chatSend").click();
	await settle();
	assert.equal(fake.sent.length, 0, "nothing rides the dead socket");

	// the reconnect: the resume join re-binds the session first, and the
	// buffered intent replays behind it
	fake.handlers.connect();
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables", "join", "chat" ], "the intent rides the resume join");
	assert.deepEqual(fake.sent[2].payload, { text: "hold that" });

	// a refused resume drops the buffer instead: its intents would fail
	// not-seated against the dead seat all the same
	reset(h.S);
	fake.sent.length = 0;
	h.applyConnection(false);
	h.$("chatInput").value = "second";
	h.$("chatSend").click();
	await settle();
	assert.equal(fake.sent.length, 0);
	fake.reply = { ok: false, code: "name-taken", message: "another player already sits under that name" };
	fake.handlers.connect();
	await settle();
	fake.reply = null;
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables", "join" ], "the refused resume drops the buffer");
});

test("reconnect: a queued intent drops when the hand it meant is gone", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	let legal = { check: false, call: true, raise: true, callAmount: 25, raiseTo: 50, raiseMax: 1000 };
	let inHand = round => snap({
		status: "inhand", round: round, turn: "you", turnEndsAt: Date.now() + 30000,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: legal }
	});
	let foldButton = () => [ ...h.$("playerButtons").querySelectorAll("button") ].find(b => b.textContent === "Fold");

	// your turn, hand #1: the socket drops, and the fold waits in the queue
	h.applyState(inHand(1));
	h.render();
	h.applyConnection(false);
	let fold = foldButton();
	assert.ok(fold, "the fold button stands");
	fold.click();
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "action").length, 0, "the fold waits in the queue");

	// the reconnect lands two hands later — still your turn, a different
	// hand: the queued fold's moment passed, and it drops instead of
	// folding the hand that followed
	fake.handlers.connect();
	h.applyState(inHand(3));
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "action").length, 0, "the stale fold dropped");
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables", "join" ], "only the resume rode");

	// the same hand and the same turn: the intent rides after all
	reset(h.S);
	fake.sent.length = 0;
	h.applyState(inHand(4));
	h.render();
	h.applyConnection(false);
	fold = foldButton();
	fold.click();
	await settle();
	fake.handlers.connect();
	h.applyState(inHand(4));
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "action").length, 1, "the fresh fold rides the resume");
	assert.deepEqual(fake.sent.find(e => e.msg === "action").payload, { type: "fold" });

	// chat is table-bound, not hand-bound: it rides whatever the resume lands on
	reset(h.S);
	fake.sent.length = 0;
	h.applyConnection(false);
	h.$("chatInput").value = "hold that";
	h.$("chatSend").click();
	await settle();
	fake.handlers.connect();
	h.applyState(snap({ status: "waiting", round: 9, players: [ seat("you", "You") ] }));
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "chat").length, 1, "the chat rides across the hands");
});

test("reconnect: the queue dies with the seat — replaced or gone", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// a replaced window: the queued chat dies with the seat it was bound to,
	// and the next connect rides the registry alone — the replaced window's
	// table went with the seat, and the login's name alone rides no resume:
	// it waits in the lobby rather than war the seat back from the live
	// window with a home-table rebuy
	h.applyConnection(false);
	h.$("chatInput").value = "ghost";
	h.$("chatSend").click();
	await settle();
	h.applyError({ code: "replaced", message: "the player reconnected from another connection" });
	fake.sent.length = 0;
	fake.handlers.connect();
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables" ],
		"the ghost window's queued chat died with it");

	// a vanished table: the queue dies with the room the same way
	reset(h.S);
	fake.sent.length = 0;
	h.applyConnection(false);
	h.$("chatInput").value = "orphan";
	h.$("chatSend").click();
	await settle();
	h.applyError({ code: "table-gone", message: "the table closed" });
	fake.handlers.connect();
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "chat").length, 0, "the orphaned chat died with the table");
});

test("the wire: a lost ack settles — synthetic failure up, re-queue down", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	let actions = await import("../client/actions.js");

	// the emit's timer is the mock's: tick the ack deadline without waiting
	// it out, and restore the real timers afterwards
	mock.timers.enable({ apis: [ "setTimeout" ] });
	let drain = async () => { for(let i = 0; i < 20; i++) await null; };
	let sendChat = text => {
		h.$("chatInput").value = text;
		h.$("chatSend").click();
	};

	try {
		// connected, but the ack never lands: at the deadline the intent
		// settles with a synthetic failure — logged once — instead of
		// hanging its promise (and the button's ack-riding re-enable) forever
		fake.lost = true;
		sendChat("hello?");
		await drain();
		assert.ok(fake.sent.some(e => e.msg === "chat"), "the emit rode");
		assert.equal(h.S.log.length, 0, "nothing logged before the deadline");
		mock.timers.tick(actions.ACK_TIMEOUT_MS);
		await drain();
		assert.equal(h.S.log[h.S.log.length - 1].text, "⚠ the server did not answer in time",
			"the synthetic failure settles the promise");

		// the connection dies under an in-flight emit: at the deadline the
		// intent re-queues for the reconnect instead, and the reconnect's
		// flush replays it behind the resume
		reset(h.S);
		fake.sent.length = 0;
		sendChat("hold that");
		await drain();
		h.applyConnection(false);
		await drain();
		mock.timers.tick(actions.ACK_TIMEOUT_MS);
		await drain();
		assert.equal(h.S.log.length, 0, "the re-queue stays quiet");
		assert.equal(fake.sent.filter(e => e.msg === "chat").length, 1, "the re-queue has not re-sent yet");

		fake.lost = false;
		fake.sent.length = 0;
		fake.handlers.connect();
		await drain();
		assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables", "join", "chat" ],
			"the re-queued chat rides the resume");
	}
	finally {
		mock.reset();
		fake.lost = false;
	}
});

test("header: the connection lamp, the table info, chat, and the leave", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	h.render();

	// the lamp starts lit, and the table info rides the header's middle
	assert.equal(h.$("connLabel").textContent, "Connected");
	assert.ok(!h.$("conn").classList.contains("off"));
	assert.equal(h.$("tableInfo").textContent, "");
	assert.equal(h.$("leave").hidden, true, "the lobby has no table to leave");
	assert.equal(h.$("chatRow").hidden, true);

	// the lamp goes dark while the socket is down, and lights again
	h.applyConnection(false);
	assert.equal(h.$("connLabel").textContent, "Disconnected");
	assert.ok(h.$("conn").classList.contains("off"));
	h.applyConnection(true);
	assert.equal(h.$("connLabel").textContent, "Connected");
	assert.ok(!h.$("conn").classList.contains("off"));

	// seated: the table info fills the middle, and the header's Leave rises
	// right after it — the one way out, your seat or the watch alike
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.equal(h.$("tableInfo").textContent, "House Table  ·  blinds 10/25");
	assert.equal(h.$("leave").hidden, false, "the header carries the way out");
	assert.equal(h.$("leave").textContent, "Leave");
	assert.equal(h.$("playerMeta").hidden, true, "the box's arm stands down for a seat");
	assert.equal(h.$("chatRow").hidden, false);

	// chat wiring
	h.$("chatInput").value = "  gl hf  ";
	h.$("chatSend").click();
	await settle();
	let chat = fake.sent.find(e => e.msg === "chat");
	assert.deepEqual(chat.payload, { text: "gl hf" }, "trimmed");
	assert.equal(h.$("chatInput").value, "", "input cleared");

	// Enter in the chat box sends too
	h.$("chatInput").value = "again";
	h.$("chatInput").dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter" }));
	await settle();
	assert.equal(fake.sent.filter(e => e.msg === "chat").length, 2);

	// back up: the leave intent rides the live socket (down, it would wait
	// in the queue for the resume — its own test below covers that)
	h.applyConnection(true);

	// leave: the seat clears back to the lobby — the header's button
	h.$("leave").click();
	await settle();
	assert.ok(fake.sent.some(e => e.msg === "leave"));
	assert.equal(h.S.snapshot, null);
	assert.equal(h.$("tableInfo").textContent, "", "the middle empties with the seat");
	assert.equal(h.$("leave").hidden, true, "the way out goes with the table");
});

test("dealer: start button for the dealer, hints otherwise", async () => {
	let h = await harness();
	reset(h.S);
	let line = h.$("statusLine"), away = h.$("away");

	// two seated, I hold the button: the status line carries Start hand +
	// auto-start countdown
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		button: 0, startsAt: Date.now() + 5000
	}));
	h.render();
	let startBtn = [ ...line.querySelectorAll("button") ].find(b => b.textContent === "Start hand");
	assert.ok(startBtn, "the dealer gets a start control");
	assert.ok(line.querySelector("[data-countdown]"), "auto-start countdown shown");
	startBtn.click();
	await settle();
	assert.ok(fake.sent.some(e => e.msg === "start"));

	// same table, someone else holds the button: just the hint — and the
	// sit-out toggle, which rides the header for every seated player
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		button: 1, startsAt: Date.now() + 5000
	}));
	h.render();
	assert.equal(away.hidden, false, "the header carries the toggle");
	assert.equal(away.textContent, "Sit out");
	assert.match(line.textContent, /Waiting for players…/);
	assert.ok(line.querySelector("[data-countdown]"));

	// a held-away seat: the countdown is dead and the hint names who the
	// table waits for, not "players"
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada", { connected: false }) ],
		button: 1, startsAt: null
	}));
	h.render();
	assert.match(line.textContent, /Waiting for Ada to reconnect…/);
	assert.equal(line.querySelector("[data-countdown]"), null);

	// the dealer with a held-away seat: the gate is the gate — no Start
	// control the server would refuse by name, and the hint names the
	// held seat the same way the non-dealer's does
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada", { connected: false }) ],
		button: 0, startsAt: null
	}));
	h.render();
	assert.equal(line.querySelectorAll("button").length, 0, "the dealer's start waits with the seat");
	assert.match(line.textContent, /Waiting for Ada to reconnect…/);

	// alone at the table: no countdown yet
	h.applyState(snap({ players: [ seat("you", "You") ], startsAt: Date.now() + 5000 }));
	h.render();
	assert.match(line.textContent, /Waiting for players…/);
	assert.equal(line.querySelector("[data-countdown]"), null);

	// mid-hand: the line's waiting status stands down, the toggle stays
	h.applyState(snap({ status: "inhand", players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.equal(line.querySelectorAll("button").length, 0);
	assert.equal(away.hidden, false, "the toggle rides whatever the table does");

	// a spectator holds no seat: no toggle, and the watch's hint on the line
	h.applyState(snap({ spectator: true, players: [ seat("ada", "Ada"), seat("bo", "Bo") ] }));
	h.render();
	assert.equal(away.hidden, true, "the watch takes no toggle");
	assert.match(line.textContent, /Spectating…/);
});

test("sit out: the toggle flips and emits, the seat reads sitting out", async () => {
	let h = await harness();
	reset(h.S);
	let away = h.$("away");

	h.applyState(snap({
		button: 1,
		players: [ seat("you", "You"), seat("ada", "Ada") ]
	}));
	h.render();
	assert.equal(away.hidden, false, "the seated player gets the toggle");
	assert.equal(away.textContent, "Sit out");
	away.click();
	await settle();
	let sent = fake.sent.find(e => e.msg === "away");
	assert.ok(sent, "the click emits the away intent");
	assert.equal(sent.payload.away, true);

	// the server's answer: the seat sits out — the toggle flips to Back in,
	// and the seat box dims with "sitting out" in its status
	h.applyState(snap({
		button: 1,
		players: [ seat("you", "You", { away: true }), seat("ada", "Ada") ]
	}));
	h.render();
	assert.equal(away.textContent, "Back in", "the toggle offers the way back");
	let rows = [ ...h.$("playerList").children ];
	let you = rows[0];
	assert.ok(you.className.includes("away"));
	assert.equal(you.querySelector(".seatStatus").textContent, "sitting out");

	// back in: the plain toggle again, and the intent mirrors
	away.click();
	await settle();
	let last = fake.sent[fake.sent.length - 1];
	assert.equal(last.msg, "away");
	assert.equal(last.payload.away, false);
});

test("sit out: the blind pills mirror the engine's sitter-aware blinds", async () => {
	let h = await harness();
	reset(h.S);
	let blindOf = id => {
		let row = [ ...h.$("playerList").children ].find(r => r.querySelector(".seatName").textContent.startsWith(id));
		let pill = row.querySelector(".blindFlag");
		return pill.hidden ? null : pill.textContent;
	};

	// three live seats among sitters keep the multi-way shape: the blinds
	// post to the first two live seats left of the button, the sitter's pill
	// goes dark
	h.applyState(snap({
		button: 0,
		players: [
			seat("you", "You"), seat("ada", "Ada"),
			seat("bo", "Bo", { away: true }), seat("cy", "Cy")
		]
	}));
	h.render();
	assert.equal(blindOf("Ada"), "SB");
	assert.equal(blindOf("Cy"), "BB");
	assert.equal(blindOf("Bo"), null, "the sitter posts none");
	assert.equal(blindOf("You"), null);

	// two live seats keep the heads-up shape when the button is live, even
	// with a sitter between the seats
	h.applyState(snap({
		button: 0,
		players: [ seat("you", "You"), seat("ada", "Ada", { away: true }), seat("cy", "Cy") ]
	}));
	h.render();
	assert.equal(blindOf("You"), "SB");
	assert.equal(blindOf("Cy"), "BB");
	assert.equal(blindOf("Ada"), null, "the sitter posts none");

	// one live seat posts nothing at all
	h.applyState(snap({
		button: 0,
		players: [ seat("you", "You"), seat("ada", "Ada", { away: true }), seat("cy", "Cy", { away: true }) ]
	}));
	h.render();
	assert.equal(blindOf("You"), null);
	assert.equal(blindOf("Ada"), null);
	assert.equal(blindOf("Cy"), null);
});

test("actions: legal buttons, raise slider, emitted intents", async () => {
	let h = await harness();
	reset(h.S);
	let box = h.$("playerButtons");
	let legal = { check: false, call: true, raise: true, callAmount: 100, raiseTo: 150, raiseMax: 950 };

	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		pot: { inPot: 200, inFront: 50, total: 250 },
		players: [ seat("you", "You", { chips: 900, wager: 50 }), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: legal }
	}));
	h.render();

	let buttons = () => [ ...box.querySelectorAll("button") ].map(b => b.textContent);
	assert.deepEqual(buttons(), [ "Call 100", "Raise (150)", "Fold", "1/2 Pot", "Pot", "2x Pot", "All In" ],
		"no check when facing a bet — the actions' column reads first, the component after");

	// the area stands in two columns: the actions' column on the left, the
	// raise component filling the right
	assert.deepEqual([ ...box.children ].map(e => e.className), [ "actCol", "raiseBox" ]);
	assert.deepEqual([ ...box.firstChild.children ].map(b => b.textContent), [ "Call 100", "Raise (150)", "Fold" ]);

	let slider = () => box.querySelector(".raiseSlider");
	let label = () => box.querySelector(".raiseLabel");
	let raiseBtn = () => [ ...box.querySelectorAll("button") ].find(b => b.className.includes("btnRaise"));
	let press = name => [ ...box.querySelectorAll("button") ].find(b => b.textContent === name).click();

	assert.ok(slider());
	assert.equal(slider().min, "150");
	assert.equal(slider().max, "950");
	assert.equal(slider().step, "25", "the slider slides in big-blind increments");
	assert.equal(label().textContent, "Raise to 150");

	// the slider, the presets, and All In live in the raise component — one
	// bordered unit — with the commit button outside it, reading the verb
	// at the slider's amount
	let raiseBox = box.querySelector(".raiseBox");
	assert.ok(raiseBox);
	assert.equal(raiseBox.querySelector(".raiseSlider"), slider());
	assert.deepEqual([ ...raiseBox.querySelectorAll("button") ].map(b => b.textContent), [ "1/2 Pot", "Pot", "2x Pot", "All In" ]);
	assert.ok(!raiseBox.querySelector(".btnRaise"));

	slider().value = "400";
	slider().dispatchEvent(new h.dom.window.Event("input"));
	assert.equal(label().textContent, "Raise to 400", "label follows the slider");

	// presets drive the slider to their pot multiple + call: pot 250, call 100
	press("1/2 Pot");
	assert.equal(slider().value, "225");
	assert.equal(label().textContent, "Raise to 225");
	press("Pot");
	assert.equal(slider().value, "350");
	assert.equal(label().textContent, "Raise to 350");
	press("2x Pot");
	assert.equal(slider().value, "600");
	assert.equal(label().textContent, "Raise to 600");

	let click = async name => {
		box.querySelectorAll("button").forEach(b => { b.disabled = false; });
		[ ...box.querySelectorAll("button") ].find(b => b.textContent === name).click();
		await settle();
		return fake.sent[fake.sent.length - 1];
	};

	assert.deepEqual((await click("Fold")).payload, { type: "fold" });
	press("1/2 Pot");
	assert.deepEqual((await click("Raise (225)")).payload, { type: "raise", to: 225 }, "raise follows the preset");

	// All In never fires on its own: it winds the slider to the max, the
	// Raise button's face turns ALL IN, and that button commits the shove
	press("All In");
	assert.equal(slider().value, "950", "All In sets the slider to the max");
	assert.equal(label().textContent, "Raise to 950");
	assert.equal(raiseBtn().textContent, "ALL IN", "the Raise button becomes ALL IN at the max");
	assert.deepEqual((await click("ALL IN")).payload, { type: "allin" }, "the ALL IN button commits the all-in");
	assert.deepEqual((await click("Call 100")).payload, { type: "call" });

	// presets stay inside the legal range: a huge pot doubles past raiseMax…
	h.applyState(snap({
		status: "inhand", stage: 2, turn: "you",
		pot: { inPot: 5000, inFront: 0, total: 5000 },
		players: [ seat("you", "You", { chips: 250, wager: 50 }), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: true, callAmount: 100, raiseTo: 150, raiseMax: 300 } }
	}));
	h.render();
	press("2x Pot");
	assert.equal(slider().value, "300", "clamped to raiseMax");
	assert.equal(raiseBtn().textContent, "ALL IN", "a clamp to the max still turns the button ALL IN");

	// …and a tiny pot to raiseTo
	h.applyState(snap({
		status: "inhand", stage: 3, turn: "you",
		pot: { inPot: 10, inFront: 0, total: 10 },
		players: [ seat("you", "You", { chips: 900, wager: 50 }), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: true, callAmount: 120, raiseTo: 400, raiseMax: 950 } }
	}));
	h.render();
	press("1/2 Pot");
	assert.equal(slider().value, "400", "clamped to raiseTo");
	assert.equal(raiseBtn().textContent, "Raise (400)", "off the max, the button reads Raise at the amount again");

	// short stack: no raise range, no component, all-in is just a call
	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		players: [ seat("you", "You", { chips: 30, wager: 0 }), seat("ada", "Ada", { wager: 100 }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: false, callAmount: 30, raiseTo: 30, raiseMax: 30 } }
	}));
	h.render();
	assert.deepEqual(buttons(), [ "Call 30", "All In", "Fold" ]);
	assert.equal(box.querySelector(".raiseSlider"), null);
	assert.equal(box.querySelector(".raiseBox"), null, "no raise range, no component");
	assert.deepEqual([ ...box.children ].map(e => e.className), [ "actCol" ], "the lone column stands alone");
	assert.deepEqual((await click("All In")).payload, { type: "allin" }, "the lone All In still fires");
});

test("actions: facing a call reads Raise, facing nothing reads Bet", async () => {
	let h = await harness();
	reset(h.S);
	let box = h.$("playerButtons");
	let raiseBtn = () => [ ...box.querySelectorAll("button") ].find(b => b.className.includes("btnRaise"));
	let label = () => box.querySelector(".raiseLabel");
	let slide = value => {
		let slider = box.querySelector(".raiseSlider");
		slider.value = value;
		slider.dispatchEvent(new h.dom.window.Event("input"));
	};

	// preflop, the big blind's option: the blinds already in front, nothing
	// to call — the wager in is the street's first bet, carrying its amount
	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		players: [ seat("you", "You", { wager: 25 }), seat("ada", "Ada", { wager: 10 }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: true, call: false, raise: true, callAmount: 0, raiseTo: 50, raiseMax: 1025 } }
	}));
	h.render();
	assert.equal(label().textContent, "Bet to 50");
	assert.equal(raiseBtn().textContent, "Bet (50)");

	// the amount rides the slider, the verb stays
	slide("75");
	assert.equal(label().textContent, "Bet to 75");
	assert.equal(raiseBtn().textContent, "Bet (75)");

	// preflop, facing the blinds: the call in front makes it a Raise
	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		players: [ seat("you", "You"), seat("ada", "Ada", { wager: 25 }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: true, callAmount: 25, raiseTo: 50, raiseMax: 1025 } }
	}));
	h.render();
	assert.equal(label().textContent, "Raise to 50");
	assert.equal(raiseBtn().textContent, "Raise (50)");

	// preflop, a raise in front: still a Raise
	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		players: [ seat("you", "You", { wager: 25 }), seat("ada", "Ada", { wager: 100 }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: true, callAmount: 75, raiseTo: 150, raiseMax: 1000 } }
	}));
	h.render();
	assert.equal(label().textContent, "Raise to 150");
	assert.equal(raiseBtn().textContent, "Raise (150)");

	// postflop, checked around to the actor: the first wager in is a Bet
	h.applyState(snap({
		status: "inhand", stage: 2, turn: "you",
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: true, call: false, raise: true, callAmount: 0, raiseTo: 25, raiseMax: 1000 } }
	}));
	h.render();
	assert.equal(raiseBtn().textContent, "Bet (25)");

	// postflop, a bet in front: a Raise
	h.applyState(snap({
		status: "inhand", stage: 2, turn: "you",
		players: [ seat("you", "You"), seat("ada", "Ada", { wager: 50 }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: false, call: true, raise: true, callAmount: 50, raiseTo: 100, raiseMax: 1000 } }
	}));
	h.render();
	assert.equal(raiseBtn().textContent, "Raise (100)");

	// at the top of the range the shove face still wins over the verb
	slide("1000");
	assert.equal(raiseBtn().textContent, "ALL IN");
});

test("actions: the status line carries the hints while it is not my turn", async () => {
	let h = await harness();
	reset(h.S);
	let box = h.$("playerButtons"), line = h.$("statusLine");

	h.applyState(snap({
		status: "inhand", turn: "ada",
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();
	assert.equal(box.querySelectorAll("button").length, 0);
	assert.equal(box.textContent, "", "the button row keeps its quiet");
	assert.equal(line.hidden, false);
	assert.match(line.textContent, /Ada to act…/);

	// the waiting table's hint rides the line too — the dealer's seat is
	// Ada's here, so the line waits with the players, not a start control
	h.applyState(snap({ button: 1, players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.match(line.textContent, /Waiting for players…/);

	h.applyState(snap({ status: "showdown", players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.match(line.textContent, /Next hand soon…/);

	// my turn: the controls take the row and the status line stands down
	h.applyState(snap({
		status: "inhand", stage: 1, turn: "you",
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: { check: true, call: false, raise: false, callAmount: 0, raiseTo: 0, raiseMax: 0 } }
	}));
	h.render();
	assert.ok(box.querySelector("button"), "the action row returns");
	assert.equal(line.textContent, "", "the status line stands down while the controls show, keeping its row");
});

test("sit out: a busted seat stays put — no sit-down control, the line reads the wait", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	let box = h.$("playerButtons"), line = h.$("statusLine"), away = h.$("away");

	// the busted snapshot: chips below the big blind, the seat away. The seat
	// stays — the header's toggle carries the way back (the toggle's own test
	// above), and the action row keeps its quiet for the sitter
	h.applyState(snap({
		button: 1, startsAt: null,
		players: [ seat("you", "You", { away: true, chips: 5 }), seat("ada", "Ada") ]
	}));
	h.render();
	assert.equal(h.$("playerName").textContent, "You", "the seat holder's name carries no suffix");
	assert.equal(box.querySelectorAll("button").length, 0, "the action row stays quiet");
	assert.match(line.textContent, /Waiting for players…/);
	assert.equal(line.querySelector("[data-countdown]"), null, "one live seat: no countdown to arm");
	assert.equal(away.textContent, "Back in", "the toggle offers the way back");

	// the admin's top-up syncs live: the chips land on the seated stack, the
	// seat still sitting out — the player's own toggle is the way back in
	h.applyState(snap({
		button: 1, startsAt: null,
		players: [ seat("you", "You", { away: true, chips: 500 }), seat("ada", "Ada") ]
	}));
	h.render();
	assert.equal(box.querySelectorAll("button").length, 0);
	assert.match(line.textContent, /Waiting for players…/);
});

test("showdown: the winner's Show button replaces the action column", async () => {
	let h = await harness();
	reset(h.S);
	let box = h.$("playerButtons"), line = h.$("statusLine");

	// the uncontested win's winner is offered the Show — the status line
	// stands down for the control the way it does for the action row
	h.applyState(snap({
		status: "showdown",
		players: [ seat("you", "You", { hand: [ "As", "Kh" ] }), seat("ada", "Ada", { folded: true }) ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null, showable: true }
	}));
	h.render();
	let buttons = [ ...box.querySelectorAll("button") ];
	assert.equal(buttons.length, 1);
	assert.equal(buttons[0].textContent, "Show cards");
	assert.ok(buttons[0].className.includes("btnShow"));
	assert.equal(line.textContent, "", "the status line stands down for the controls, keeping its row");

	// the show intent goes out…
	buttons[0].click();
	await settle();
	assert.deepEqual(fake.sent[fake.sent.length - 1], { msg: "show", payload: {} });

	// no button without the flag: the plain showdown hint returns
	h.applyState(snap({
		status: "showdown",
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: null, legal: null, showable: false }
	}));
	h.render();
	assert.equal(box.querySelectorAll("button").length, 0);
	assert.match(line.textContent, /Next hand soon…/);
});

test("seats: rows, flags, classes, status, reorder, removal", async () => {
	let h = await harness();
	reset(h.S);
	let list = h.$("playerList");
	let rows = () => [ ...list.children ];
	let nameOf = row => row.querySelector(".seatName").textContent;

	h.applyState(snap({
		button: 1,
		players: [
			seat("you", "You", { chips: 975 }),
			seat("ada", "Ada", { chips: 1000, wager: 25, folded: true }),
			seat("bo", "Bo", { chips: 1025, allIn: true }),
			seat("cy", "Cy", { chips: 500, connected: false })
		]
	}));
	h.render();

	assert.equal(rows().length, 4);
	assert.deepEqual(rows().map(nameOf), [ "You (you)", "Ada", "Bo", "Cy" ]);

	let you = rows()[0], ada = rows()[1], bo = rows()[2], cy = rows()[3];
	assert.equal(ada.querySelector(".dealerFlag").hidden, false, "button on Ada");
	assert.equal(you.querySelector(".dealerFlag").hidden, true);
	assert.equal(you.querySelector(".seatChips").textContent, "975");
	assert.equal(ada.querySelector(".seatWager").textContent, "bet 25");
	assert.ok(ada.className.includes("folded"));
	assert.equal(ada.querySelector(".seatStatus").textContent, "folded");
	assert.ok(bo.className.includes("allin"));
	assert.equal(bo.querySelector(".seatStatus").textContent, "ALL IN");
	assert.ok(cy.className.includes("offline"));
	assert.equal(cy.querySelector(".seatStatus").textContent, "offline");

	// blind pills: four players, button on Ada (seat 1) → SB on Bo, BB on Cy
	let blindOf = row => row.querySelector(".blindFlag");
	assert.equal(blindOf(bo).hidden, false);
	assert.equal(blindOf(bo).textContent, "SB");
	assert.ok(blindOf(bo).className.includes("sb"));
	assert.equal(blindOf(cy).hidden, false);
	assert.equal(blindOf(cy).textContent, "BB");
	assert.ok(blindOf(cy).className.includes("bb"));
	assert.equal(blindOf(you).hidden, true);
	assert.equal(blindOf(ada).hidden, true);

	// my own box leads, the rest follow the snapshot's order; a left seat
	// loses its row (here the snapshot's Bo-first order still yields to it)
	h.applyState(snap({
		button: 2,
		players: [ seat("bo", "Bo"), seat("you", "You"), seat("ada", "Ada") ]
	}));
	h.render();
	assert.deepEqual(rows().map(nameOf), [ "You (you)", "Bo", "Ada" ]);
	assert.equal(ada.querySelector(".dealerFlag").hidden, false, "the dealer flag rides the seat (index 2), not the box's place");
	assert.equal(bo.querySelector(".dealerFlag").hidden, true);

	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.deepEqual(rows().map(nameOf), [ "You (you)", "Ada" ]);

	// a spectator holds no seat: the order stands as the snapshot has it
	h.applyState(snap({ spectator: true, players: [ seat("ada", "Ada"), seat("bo", "Bo") ] }));
	h.render();
	assert.deepEqual(rows().map(nameOf), [ "Ada", "Bo" ]);

	// heads-up: the button posts the small blind, the other seat the big one
	assert.equal(blindOf(rows()[0]).textContent, "SB");
	assert.equal(blindOf(rows()[0]).hidden, false);
	assert.equal(blindOf(rows()[1]).textContent, "BB");
	assert.equal(blindOf(rows()[1]).hidden, false);

	// the acting player's row carries the turn clock, to the right of the name
	h.applyState(snap({
		status: "inhand", turn: "you", turnEndsAt: Date.now() + 4000,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();
	assert.ok(rows()[0].className.includes("turn"));
	let cd = rows()[0].querySelector(".countdown");
	assert.ok(cd, "turn countdown rendered");
	assert.ok(cd.closest(".seatHead"), "the clock rides the head row, beside the name");
	assert.ok(Number(cd.dataset.countdown) > Date.now());
	assert.equal(rows()[1].querySelector(".seatTimer").hidden, true, "the quiet seats hide their clock");
});

test("seats: the winner's box and badge light until the round resets", async () => {
	let h = await harness();
	reset(h.S);
	let list = h.$("playerList");
	let rows = () => [ ...list.children ];
	let result = { round: 1, board: [], rank: null, pots: [ { amount: 35, winners: [ "Ada" ] } ], winners: [ "Ada" ] };

	// the showdown snapshot carries the result: Ada's box is the winner's
	h.applyState(snap({
		status: "showdown", result: result,
		players: [ seat("you", "You", { folded: true }), seat("ada", "Ada") ]
	}));
	h.render();
	assert.ok(rows()[1].className.includes("winner"), "the winner's box lights up");
	let pill = rows()[1].querySelector(".winnerFlag");
	assert.equal(pill.hidden, false);
	assert.equal(pill.textContent, "Winner");
	assert.ok(pill.closest(".seatHead"), "the title rides the data column's head row, beside the blind pills");
	assert.equal(rows()[0].querySelector(".winnerFlag").hidden, true, "the loser stays quiet");
	assert.ok(!rows()[0].className.includes("winner"));

	// the round resets: the aged-out result stops matching and the light goes out
	h.applyState(snap({ status: "waiting", round: 2, result: result, players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.ok(!rows()[1].className.includes("winner"), "the highlight clears with the round");
	assert.equal(rows()[1].querySelector(".winnerFlag").hidden, true);

	// and a fresh result lights the new winner — a split pot lights every winner
	h.applyState(snap({
		status: "showdown", round: 2,
		result: { round: 2, board: [], rank: null, pots: [], winners: [ "You", "Ada" ] },
		players: [ seat("you", "You"), seat("ada", "Ada") ]
	}));
	h.render();
	assert.ok(rows()[0].className.includes("winner") && rows()[1].className.includes("winner"), "a split pot lights both winners");
});

test("seats: the list is not re-appended when nothing moves", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	let list = h.$("playerList");
	let inhand = over => snap(Object.assign({ status: "inhand", stage: 1 }, over));

	h.applyState(inhand({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();
	assert.equal(list.querySelectorAll(".seatCards img").length, 2, "Ada's backs are up");

	// count every DOM move renderSeats could make on the list
	let moves = 0,
		rawInsert = list.insertBefore.bind(list),
		rawAppend = list.appendChild.bind(list);
	list.insertBefore = (n, ref) => { moves++; return rawInsert(n, ref); };
	list.appendChild = n => { moves++; return rawAppend(n); };

	// clicking the big cards toggles the peek, which re-renders the whole
	// page: the list must come through untouched, or its small cards replay
	// their fade-in and flicker for a toggle they have no part in
	h.$("playerCards").click();
	assert.equal(h.S.peek, true, "the big cards toggled face-up");
	assert.equal(moves, 0, "an unchanged ring is left alone");

	// a real reorder still moves: my box stays pinned first, so the move
	// has to come from the others — Bo cuts in ahead of Ada
	h.applyState(inhand({
		players: [ seat("you", "You"), seat("bo", "Bo"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();
	assert.ok(moves > 0, "the reorder moved rows");
	assert.deepEqual([ ...list.children ].map(r => r.querySelector(".seatName").textContent), [ "You (you)", "Bo", "Ada" ]);
});

test("seats: the cards hold the left and the data stacks to their right", async () => {
	let h = await harness();
	reset(h.S);
	let list = h.$("playerList");

	h.applyState(snap({
		button: 0,
		players: [
			seat("you", "You", { chips: 975, wager: 25, total: 25 }),
			seat("ada", "Ada", { chips: 800, wager: 30, total: 105 })
		]
	}));
	h.render();

	let rows = [ ...list.children ],
		ada = rows[1];

	// the box lays its halves out: the hole cards' column, then the data
	// column beside it
	assert.deepEqual([ ...ada.children ].map(e => e.className.split(" ")[0]),
		[ "seatCards", "seatData" ]);

	// the data column stacks the three rows: identity, money, cards & status
	assert.deepEqual([ ...ada.querySelector(".seatData").children ].map(e => e.className.split(" ")[0]),
		[ "seatHead", "seatMoney", "seatFoot" ]);
	assert.equal(ada.querySelector(".seatHead .seatName").textContent, "Ada");
	assert.equal(ada.querySelector(".seatMoney .seatChips").textContent, "800");
	assert.ok(ada.querySelector(".seatFoot .seatStatus"));

	// the foot row carries the status alone — the way out lives in the
	// header — and the cards lead the box itself, hard left, never shifted
	// by what the status shows
	let foot = [ ...ada.querySelector(".seatFoot").children ].map(e => e.className.split(" ")[0]);
	assert.deepEqual(foot, [ "seatStatus" ]);

	// the money row: the street wager, plus the hand total once it differs
	assert.equal(ada.querySelector(".seatWager").textContent, "bet 30");
	assert.equal(ada.querySelector(".seatTotal").textContent, "tot 105");
	assert.equal(rows[0].querySelector(".seatTotal").textContent, "", "the total hides while it equals the wager");

	// the name's title carries the full name behind the ellipsis
	assert.equal(ada.querySelector(".seatName").title, "Ada");
});

test("cards: opponent backs, showdown reveals, board, pot, own hand peek", async () => {
	let h = await harness();
	reset(h.S);

	h.applyState(snap({
		status: "inhand", stage: 1,
		board: [ "As", "Kd", "9h" ],
		pot: { inPot: 150, inFront: 25, total: 175 },
		players: [
			seat("you", "You", { wager: 25 }),
			seat("ada", "Ada", { wager: 25 }),
			seat("bo", "Bo", { folded: true, wager: 0 })
		],
		you: { seat: 0, hand: [ "As", "Kd" ], legal: null }
	}));
	h.render();

	// the box lays its halves side by side: cards hold the left, the
	// options flow to their right, and the identity arm holds the right
	// edge (the way out rides the header now)
	assert.deepEqual([ ...h.$("playerBox").children ].map(e => e.id), [ "playerCards", "playerButtons", "playerMeta" ]);

	// board + pot
	assert.equal(h.$("gameCards").querySelectorAll("img").length, 3);
	assert.equal(h.$("pot").hidden, false);
	assert.equal(h.$("pot").textContent, "Pot 175  ·  25 in front");

	// opponents: live hands are backs, folded hands are blank
	let rows = [ ...h.$("playerList").children ];
	assert.equal(rows[1].querySelectorAll(".seatCards img").length, 2);
	assert.equal(rows[1].querySelector(".seatCards img").src.endsWith("images/b1fv.svg"), true);
	assert.ok(rows[1].querySelector(".seatCards img").className.includes("cardBack"), "the back carries its class");
	assert.equal(rows[2].querySelectorAll(".seatCards img").length, 0);

	// my cards start face-down and peek on click
	let mine = () => [ ...h.$("playerCards").querySelectorAll("img") ].map(i => i.src.split("/").pop());
	assert.deepEqual(mine(), [ "b1fv.svg", "b1fv.svg" ]);
	h.$("playerCards").click(); // initDom wires the peek toggle only when seated…
	assert.deepEqual(mine(), [ "b1fv.svg", "b1fv.svg" ], "peek needs initDom");
	h.initDom();
	h.$("playerCards").click();
	assert.deepEqual(mine(), [ "As.svg", "Kd.svg" ]);

	// the toggle flips in place: the same image elements stay on the page,
	// wearing the flip class — no teardown, no fade-from-blank
	let before = [ ...h.$("playerCards").querySelectorAll("img") ];
	h.$("playerCards").click();
	let after = [ ...h.$("playerCards").querySelectorAll("img") ];
	assert.deepEqual(after, before, "the same image elements turn over");
	assert.ok(after[0].className.includes("cardFlip"), "the turned card wears the flip");
	assert.deepEqual(mine(), [ "b1fv.svg", "b1fv.svg" ], "and show their backs again");

	// showdown reveals everyone
	h.applyState(snap({
		status: "showdown", stage: 4,
		board: [ "As", "Kd", "9h", "2c", "7s" ],
		players: [
			seat("you", "You", { hand: [ "As", "Kd" ] }),
			seat("ada", "Ada", { hand: [ "Ah", "Qh" ] })
		],
		you: { seat: 0, hand: [ "As", "Kd" ], legal: null }
	}));
	h.render();
	let shown = i => [ ...h.$("playerList").children[i].querySelectorAll(".seatCards img") ].map(x => x.src.split("/").pop());
	assert.deepEqual(shown(0), [ "As.svg", "Kd.svg" ]);
	assert.deepEqual(shown(1), [ "Ah.svg", "Qh.svg" ]);
	assert.ok(!h.$("playerList").children[0].querySelector(".seatCards img").className.includes("cardBack"), "a revealed card is not a back");
	assert.deepEqual(mine(), [ "As.svg", "Kd.svg" ], "my hand face-up at showdown");

	// an empty pot hides
	h.applyState(snap({ players: [ seat("you", "You") ] }));
	h.render();
	assert.equal(h.$("pot").hidden, true);
});

test("seat quadrant: its own section above the chat, hidden until seated", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	h.render();

	// the player box holds the hole cards, the action column, and the
	// identity arm — the list no longer shares its row
	assert.deepEqual([ ...h.$("playerBox").children ].map(e => e.id),
		[ "playerCards", "playerButtons", "playerMeta" ]);

	// the list stands on its own between the player box and the chat's
	// footer, one home on every layout
	let body = [ ...h.dom.window.document.body.children ].map(e => e.id);
	assert.ok(body.indexOf("player") < body.indexOf("playerList"), "below the playing cards");
	assert.ok(body.indexOf("playerList") < body.indexOf("footer"), "above the chat");

	// hidden while there is no table, up with the first snapshot — a full
	// nine fills its nine boxes
	assert.equal(h.$("playerList").hidden, true);
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.equal(h.$("playerList").hidden, false);
	assert.equal(h.$("playerList").children.length, 2);
	assert.equal(h.$("playerList").dataset.n, "2", "the grid's shape rides the count");

	let nine = snap({ players: Array.from({ length: 9 }, (_, i) => seat("p" + i, "P" + i)) });
	h.applyState(nine);
	h.render();
	assert.equal(h.$("playerList").children.length, 9, "the grid takes a full table");
	assert.equal(h.$("playerList").dataset.n, "9");

	h.$("leave").click();
	await settle();
	h.render();
	assert.equal(h.$("playerList").hidden, true, "back to the lobby, the quadrant stands down");
	assert.equal(h.$("playerList").dataset.n, "", "the stale count goes with it");
});

test("spectator: the watch view without seat or cards, and leaving it", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();
	h.render();

	// the watch: a spectator's snapshot carries the table but no hand — the
	// seat itself is entered through the stored identity (the resume join)
	h.S.playerName = "Wendy";
	h.S.spectator = true;
	h.local.setItem("spectator", "1");
	h.applyState(snap({
		spectator: true, status: "inhand", stage: 1, turn: "ada",
		board: [ "As", "Kd", "9h" ],
		pot: { inPot: 150, inFront: 25, total: 175 },
		players: [ seat("ada", "Ada", { wager: 25 }), seat("bo", "Bo", { folded: true }) ],
		you: null
	}));
	h.render();

	assert.equal(h.$("playerName").textContent, "Wendy (spectating)");
	assert.equal(h.$("playerMeta").hidden, false, "the seatless keep the box's arm");
	assert.equal(h.$("leave").hidden, false, "the header carries the way out");
	assert.equal(h.$("leave").textContent, "Leave");

	// board + pot render; the action box stays empty, the hint rides the status line
	assert.equal(h.$("gameCards").querySelectorAll("img").length, 3);
	assert.equal(h.$("pot").textContent, "Pot 175  ·  25 in front");
	let box = h.$("playerButtons");
	assert.equal(box.querySelectorAll("button").length, 0);
	assert.equal(box.textContent, "");
	assert.equal(h.$("statusLine").hidden, false);
	assert.match(h.$("statusLine").textContent, /Spectating…/);

	// no hole cards anywhere: not in the player box, not on the seats
	assert.equal(h.$("playerCards").querySelectorAll("img").length, 0, "no hand of their own");
	let rows = [ ...h.$("playerList").children ];
	assert.equal(rows[0].querySelectorAll(".seatCards img").length, 2, "a live seat shows backs");
	assert.equal(rows[0].querySelector(".seatCards img").src.endsWith("images/b1fv.svg"), true);
	assert.equal(rows[1].querySelectorAll(".seatCards img").length, 0, "a folded seat shows none");
	assert.ok(!rows[0].querySelector(".seatName").textContent.includes("(you)"));

	// showdown: the server sends no hands to a spectator, so nothing is revealed
	h.applyState(snap({
		spectator: true, status: "showdown", stage: 4,
		board: [ "As", "Kd", "9h", "2c", "7s" ],
		players: [ seat("ada", "Ada"), seat("bo", "Bo") ],
		you: null
	}));
	h.render();
	rows = [ ...h.$("playerList").children ];
	assert.equal(rows[0].querySelectorAll(".seatCards img").length, 0);
	assert.equal(rows[1].querySelectorAll(".seatCards img").length, 0);
	assert.equal(h.$("gameCards").querySelectorAll("img").length, 5, "the board still runs out");
	assert.match(h.$("statusLine").textContent, /Spectating…/);

	// leaving the watch clears back to the lobby: the explicit leave takes
	// the seat — the login's name stays
	h.local.setItem("playerName", "Wendy");
	h.$("leave").click();
	await settle();
	assert.equal(h.S.spectator, false);
	assert.equal(h.S.playerName, "Wendy", "the login's name stays");
	assert.equal(h.local.getItem("spectator"), null);
	assert.equal(h.local.getItem("playerName"), "Wendy");
	assert.equal(h.$("lobby").hidden, false);
});

test("log: newest first, kind classes, plain text (no XSS)", async () => {
	let h = await harness();
	reset(h.S);

	h.S.log = [
		{ at: 1, text: "Hand #1", kind: "hand" },
		{ at: 2, text: "<img src=x onerror=alert(1)> joined", kind: "join" },
		{ at: 3, text: "Ada wins 175", kind: "result" },
		{ at: 4, text: "oops", kind: "error" }
	];
	h.render();

	let lines = [ ...h.$("messages").children ];
	assert.equal(lines.length, 4);
	assert.equal(lines[0].textContent, "oops");
	assert.ok(lines[0].className.includes("logError"));
	assert.equal(lines[1].textContent, "Ada wins 175");
	assert.ok(lines[1].className.includes("logResult"));
	assert.equal(lines[3].textContent, "Hand #1");

	// names/messages are text, never markup
	assert.ok(h.$("messages").textContent.includes("<img src=x onerror=alert(1)>"));
	assert.equal(h.$("messages").querySelector("img"), null, "no injected elements");

	// unknown kinds still render, plainly
	h.S.log.push({ at: 5, text: "mystery", kind: "something-new" });
	h.render();
	assert.equal(h.$("messages").children[0].textContent, "mystery");
});

test("chat: its own pane beside the game log, newest first, per-user colours, plain text", async () => {
	let h = await harness();
	reset(h.S);

	h.S.log = [ { at: 1, text: "Ada wins 175", kind: "result" } ];
	h.S.chat = [
		{ at: 2, text: "Ada: gl hf", kind: "chat" },
		{ at: 3, text: "Bob: nice hand", kind: "chat" },
		{ at: 4, text: "Cy: thanks", kind: "chat" },
		{ at: 5, text: "<img src=x onerror=alert(1)>", kind: "chat" }
	];
	h.render();

	// the chat rides its own pane, newest first — and never bleeds into
	// the game log's pane
	let lines = [ ...h.$("chatLog").children ];
	assert.equal(lines.length, 4);
	assert.equal(lines[0].textContent, "<img src=x onerror=alert(1)>");
	assert.ok(lines[0].className.includes("logChat"));
	assert.equal(lines[0].style.color, "", "a line without a speaker keeps the plain chat colour");
	assert.equal(lines[1].textContent, "Cy: thanks");
	assert.equal(lines[2].textContent, "Bob: nice hand");
	assert.equal(lines[3].textContent, "Ada: gl hf");

	// each speaker's line wears the colour they were handed when first
	// seen — a distinct one per user, never a collision
	let colors = [ lines[1], lines[2], lines[3] ].map(l => l.style.color);
	assert.ok(colors[0] && colors[1] && colors[2], "each spoken line carries its speaker's colour");
	assert.equal(new Set(colors).size, 3, "every user gets a colour of their own");

	// the same speaker again keeps the same colour — the colour is the
	// user's, not the line's
	h.applyEvent({ at: 6, text: "Ada: again", kind: "chat" });
	assert.equal(h.$("chatLog").children[0].style.color, lines[3].style.color,
		"the same user's lines share one colour");

	assert.equal(h.$("chatLog").querySelector("img"), null, "no injected elements");
	assert.equal(h.$("messages").children.length, 1, "the game log keeps its own history");
	assert.equal(h.$("messages").children[0].textContent, "Ada wins 175");
});

test("links: the page's foot carries the Admin and GitHub links, centred", async () => {
	let h = await harness();

	// the header holds no links any more — the lamp, the table info, the
	// leave, the sit-out toggle, and the login's Log out
	let header = [ ...h.$("header").querySelector(".row").children ].map(e => e.id);
	assert.deepEqual(header, [ "conn", "tableInfo", "leave", "away", "logout" ]);

	// the foot's last row closes the page: the two links with a separator
	// between them, the admin's and the repository's
	let foot = [ ...h.$("footer").children ].map(e => e.id);
	assert.equal(foot[foot.length - 1], "links", "the links close the page");
	let links = [ ...h.$("links").children ];
	assert.deepEqual(links.map(e => e.tagName.toLowerCase() + ":" + e.textContent),
		[ "a:Admin", "span:·", "a:GitHub" ]);
	assert.equal(links[0].getAttribute("href"), "/admin");
	assert.equal(links[2].getAttribute("href"), "https://github.com/coretechs/pocketpoker");
});

test("login gate: the title page stands up until the browser holds the pair", async () => {
	let h = await harness();
	reset(h.S, { playerName: "", playerPassword: "", tableName: "" });
	h.initDom();
	h.render();

	// first visit: the gate — the chip, the title, and the two-field prompt,
	// the name focused
	assert.equal(h.$("gate").hidden, false);
	assert.equal(h.$("gateTitle").textContent, "Pocket Poker");
	assert.equal(h.$("gateLogo").getAttribute("src"), "images/logo.svg");
	assert.equal(h.$("nameInput").getAttribute("maxlength"), "24", "the server's cap");
	assert.equal(h.$("passwordInput").getAttribute("type"), "password", "the password masks");
	assert.equal(h.$("passwordInput").getAttribute("maxlength"), "64", "the account's cap");
	assert.equal(h.dom.window.document.activeElement, h.$("nameInput"));

	// an empty answer leaves the gate up and rides nothing
	h.$("nameInput").value = "   ";
	h.$("passwordInput").value = "";
	h.$("nameGo").click();
	await settle();
	assert.equal(h.$("gate").hidden, false, "the empty answer leaves the gate up");
	assert.equal(h.S.playerName, "");
	assert.equal(fake.sent.length, 0, "and nothing rides the wire");

	// a name alone is not a login: the password is owed too, and the focus
	// rides the field to fill
	h.$("nameInput").value = "Bob";
	h.$("nameGo").click();
	await settle();
	assert.equal(h.$("gate").hidden, false, "the name without a password leaves the gate up");
	assert.equal(h.dom.window.document.activeElement, h.$("passwordInput"));

	// the answers are the login: trimmed, stored together, and the gate
	// stands down under the lobby — Enter rides the button
	fake.sent.length = 0;
	fake.reply = { ok: true, tables: [ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ], players: [], bank: 1250, id: "the-id" };
	h.$("passwordInput").value = " 4321 ";
	h.$("passwordInput").dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter" }));
	await settle();
	assert.equal(h.S.playerName, "Bob", "trimmed");
	assert.equal(h.S.playerPassword, "4321", "trimmed");
	assert.equal(h.local.getItem("playerName"), "Bob", "stored the moment they are given");
	assert.equal(h.local.getItem("playerPassword"), "4321");
	assert.equal(h.$("gate").hidden, true);
	assert.equal(h.$("lobby").hidden, false, "the lobby waits under the gate");

	// the gate's answer re-browses with the pair: the grant's figure and the
	// pair's derived id land before the first table pick, and the id rides
	// the storage as the self-lookup key
	assert.deepEqual(fake.sent[fake.sent.length - 1], {
		msg: "listTables",
		payload: { name: "Bob", accountPassword: "4321" }
	}, "the answer re-browses with the pair");
	assert.equal(h.S.playerId, "the-id", "the ack's id is remembered");
	assert.equal(h.local.getItem("playerId"), "the-id");
	assert.equal(h.S.bank, 1250, "the grant's figure lands before the first table pick");
	fake.reply = null;

	// a stored pair opens straight through: no gate, no prompt
	let h2 = await harness();
	reset(h2.S);
	h2.initDom();
	h2.render();
	assert.equal(h2.$("gate").hidden, true);
});

test("resume: the held pair rides the resume join, and an incomplete pair raises the gate", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// the connect's resume join carries the pair — the name, its password,
	// and the table — and the ack's id is remembered as the self-lookup key
	fake.reply = { ok: true, id: "the-id", bank: 100 };
	fake.handlers.connect();
	await settle();
	fake.reply = null;
	assert.deepEqual(fake.sent[fake.sent.length - 1], {
		msg: "join",
		payload: { name: "You", accountPassword: "pw", tableName: "House Table" }
	});
	assert.equal(h.S.playerId, "the-id", "the ack's id is remembered");
	assert.equal(h.S.bank, 100, "the ack's figure rides too");

	// the gate stands on the pair alone: a stored name with no password
	// raises it over the known name — pre-filled, the focus on the password.
	// There is nothing to refuse: a wrong password isn't wrong, it's another
	// account, and the gate rises only while the pair is incomplete
	h.S.playerPassword = "";
	h.render();
	assert.equal(h.$("gate").hidden, false, "the incomplete pair raises the gate");
	assert.equal(h.$("nameInput").value, "You", "the known name pre-fills");
	assert.equal(h.dom.window.document.activeElement, h.$("passwordInput"));
});

test("header: the Log out button signs the browser out — the gate rises, the seat goes with it", async () => {
	let h = await harness();
	reset(h.S);
	h.local.setItem("playerId", "you");
	h.local.setItem("playerName", "You");
	h.local.setItem("playerPassword", "pw");
	h.local.setItem("tableName", "House Table");
	h.initDom();
	h.render();

	// the button is the login's way out: up with the name, seated or in the
	// lobby alike — and down with it
	assert.equal(h.$("logout").hidden, false, "the held name carries the button");
	h.S.playerName = "";
	h.render();
	assert.equal(h.$("logout").hidden, true, "no name, no button");
	h.S.playerName = "You";
	h.render();

	// the seated sign-out: the leave stands the player up — its session dies
	// with it server-side — and the login goes with it: the stored pair, the
	// id the pair derived, the feeds, the remembered passwords. The id is the
	// login's now, not the browser's: the account and the browser's key are
	// one, so it leaves with the pair.
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		log: [ { at: 2, text: "Ada checks", kind: "action" } ]
	}));
	h.S.tablePasswords["Locked Table"] = "pw";
	h.applyEvent({ at: 3, text: "Ada: hi", kind: "chat" });
	h.render();
	assert.equal(h.$("logout").hidden, false);
	h.$("logout").click();
	await settle();

	assert.deepEqual(fake.sent, [ { msg: "leave", payload: {} } ], "the seat goes with the login");
	assert.equal(h.S.playerName, "");
	assert.equal(h.S.playerPassword, "");
	assert.equal(h.S.playerId, "", "the id leaves with the pair");
	assert.equal(h.S.tableName, "");
	assert.equal(h.S.spectator, false);
	assert.equal(h.S.snapshot, null);
	assert.equal(h.S.log.length, 0, "the feeds go too — the next login a stranger's");
	assert.equal(h.S.chat.length, 0);
	assert.deepEqual(h.S.tablePasswords, {}, "the remembered passwords go");
	assert.equal(h.local.getItem("playerName"), null);
	assert.equal(h.local.getItem("playerPassword"), null);
	assert.equal(h.local.getItem("tableName"), null);
	assert.equal(h.local.getItem("spectator"), null);
	assert.equal(h.local.getItem("playerId"), null, "the id leaves with the pair");
	assert.equal(h.$("gate").hidden, false, "the gate rises over an empty prompt");
	assert.equal(h.$("nameInput").value, "");

	// the lobby's sign-out: no table, no leave rides
	reset(h.S, { tableName: "" });
	h.local.setItem("playerName", "You");
	h.local.setItem("playerPassword", "pw");
	fake.sent.length = 0;
	h.render();
	assert.equal(h.$("logout").hidden, false, "the lobby carries the button too");
	h.$("logout").click();
	await settle();
	assert.deepEqual(fake.sent, [], "the lobby has nothing to leave");
	assert.equal(h.S.playerName, "");
	assert.equal(h.$("gate").hidden, false);
});

test("lobby: the registry arrives on connect, not only on broadcasts", async () => {
	let h = await harness();
	reset(h.S);

	// the connect's listTables ack fills the registry: a page loaded onto a
	// running server sees its tables without waiting for the next change to
	// push one — and the connected players ride the same ack
	fake.reply = {
		ok: true,
		tables: [ { name: "House Table", players: 2, status: "inhand", sb: 10, bb: 25 } ],
		players: [ { id: "ada", name: "Ada", table: "House Table", status: "seated" } ]
	};
	fake.handlers.connect();
	await settle();
	fake.reply = null;
	assert.equal(h.S.tables.length, 1);
	assert.equal(h.S.tables[0].name, "House Table");
	assert.equal(h.S.players.length, 1);
	assert.equal(h.S.players[0].name, "Ada");

	// the players' own push keeps the list live
	h.applyPlayers([ { id: "bob", name: "Bob", table: "High Table", status: "watching" } ]);
	assert.equal(h.S.players.length, 1);
	assert.equal(h.S.players[0].status, "watching");

	// a bare ok (no registry on it) leaves the list empty rather than stale
	reset(h.S);
	h.applyPlayers([ { id: "ada", name: "Ada", table: "House Table", status: "seated" } ]);
	h.applyTables([ { name: "Old Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);
	fake.handlers.connect();
	await settle();
	assert.deepEqual(h.S.tables, []);
	assert.deepEqual(h.S.players, [], "the players list empties with the registry");
});

test("lobby: the bank's figure rides the acks — the browse, the join, the leave", async () => {
	let h = await harness();
	let actions = await import("../client/actions.js");
	reset(h.S);
	h.initDom();
	let rows = () => [ ...h.$("lobbyList").children ];

	// no figure yet: the line steps down under the lobby — a bankless server
	// carries no bank, and the lobby simply reads without
	h.applyTables([ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();
	assert.equal(h.$("lobby").hidden, false);
	assert.equal(h.$("lobbyBank").hidden, true, "the line steps down without a figure");

	// the browse's ack feeds it: the connect's listTables rides the pair,
	// and the figure the read answers rises the line
	h.applyTables([ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);
	fake.reply = { ok: true, tables: [ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ], players: [], bank: 1250 };
	fake.handlers.connect();
	await settle();
	fake.reply = null;
	assert.deepEqual(fake.sent[0], { msg: "listTables", payload: { name: "You", accountPassword: "pw" } }, "the browse rides the pair");
	h.render();
	assert.equal(h.S.bank, 1250);
	assert.equal(h.$("lobbyBank").hidden, false, "the figure rises the line");
	assert.equal(h.$("lobbyBank").textContent, "Your bank: 1250 chips");

	// the join's ack keeps it current after the seat's movements — the
	// buy-in's debit already landed server-side. The lobby's prompt asks how
	// many chips to bring; the player's pick rides the join
	h.applyTables([ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();
	fake.sent.length = 0;
	fake.reply = { ok: true, bank: 250 };
	global.window.prompt = () => "250";
	rows()[0].querySelector("button").click();
	await settle();
	fake.reply = null;
	assert.deepEqual(fake.sent.find(x => x.msg === "join").payload.chips, 250, "the picked figure rides the join");
	h.render();
	assert.equal(h.$("lobbyBank").textContent, "Your bank: 250 chips", "the join's figure replaces the browse's");

	// the prompt's refusals: a cancelled prompt (null) and a junk answer both
	// leave the join home — the seat waits for the next, honest click. The
	// watch asks nothing at all: no seat, no buy-in
	fake.sent.length = 0;
	global.window.prompt = () => null;
	rows()[0].querySelector("button").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "join"), false, "the cancel rides no join");
	global.window.prompt = () => "1.5";
	rows()[0].querySelector("button").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "join"), false, "the junk answer rides no join");
	global.window.prompt = () => { throw new Error("the watch should not be asked"); };
	let spec = [ ...rows()[0].querySelectorAll("button") ].find(b => b.textContent === "Spec");
	spec.click();
	await settle();
	let watch = fake.sent.find(x => x.msg === "join");
	assert.equal(watch.payload.spectator, true, "the watch joins");
	assert.equal(watch.payload.chips, undefined, "and asks for no buy-in");
	global.window.prompt = undefined;

	// the leave's ack after the cash-out
	fake.reply = { ok: true, bank: 300 };
	await actions.leave();
	fake.reply = null;
	h.render();
	assert.equal(h.$("lobbyBank").textContent, "Your bank: 300 chips", "the leave's figure replaces the join's");

	// a figure that is not a number leaves the last one standing rather than
	// blanking the line
	h.applyBank(null);
	h.applyBank("9");
	h.render();
	assert.equal(h.$("lobbyBank").textContent, "Your bank: 300 chips", "the junk never blanks the line");
});

test("resume: the stored name alone waits in the lobby — the table rides the resume", async () => {
	let h = await harness();

	// logged in, browsing the lobby (the stored table gone with a Leave):
	// the connect's listTables rides, but no resume join — the lobby waits
	// for the table pick, not a rebuy at the home table
	reset(h.S, { tableName: "" });
	fake.handlers.connect();
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables" ], "no resume join without a stored table");

	// mid-table — name and table both stored: the resume joins as always
	reset(h.S);
	fake.sent.length = 0;
	fake.handlers.connect();
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables", "join" ], "the mid-table identity resumes its seat");
});

test("lobby: the table list drives the pre-join view", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	h.applyTables([
		{ name: "House Table", players: 2, status: "inhand", sb: 10, bb: 25 },
		{ name: "High Table", players: 1, status: "waiting", sb: 25, bb: 50 }
	]);
	h.render();

	// the lobby stands in for the table view before joining
	assert.equal(h.$("lobby").hidden, false);
	assert.equal(h.$("main").hidden, true);
	assert.equal(h.$("player").hidden, true);

	let rows = () => [ ...h.$("lobbyList").children ];
	assert.equal(rows().length, 2);
	assert.equal(rows()[0].querySelector(".lobbyName").textContent, "House Table");
	assert.equal(rows()[0].querySelector(".lobbyPlayers").textContent, "2 players");
	assert.equal(rows()[0].querySelector(".lobbyBlinds").textContent, "blinds 10/25");
	assert.equal(rows()[0].querySelector(".lobbyStatus").textContent, "in hand");
	assert.equal(rows()[1].querySelector(".lobbyStatus").textContent, "waiting");

	// every row carries the watch beside the seat: Join, then Spec
	let buttons = i => [ ...rows()[i].querySelectorAll("button") ];
	assert.deepEqual(buttons(0).map(b => b.textContent), [ "Join", "Spec" ]);
	assert.equal(buttons(1)[1].title, "Watch the table without taking a seat");

	// a static table's row carries no escalation cue
	assert.equal(rows()[0].querySelector(".lobbyEsc"), null);

	// the name is the login's, not the lobby's: the gate asked it before the
	// lobby ever stood, and the click joins the picked table under it
	h.S.playerName = "Bob";
	rows()[1].querySelector("button").click();
	await settle();
	assert.deepEqual(fake.sent[fake.sent.length - 1], {
		msg: "join",
		payload: { name: "Bob", accountPassword: "pw", tableName: "High Table" }
	});
	assert.equal(h.local.getItem("tableName"), "High Table");

	// the Spec button joins the same way — as the watch: the spectator flag
	// rides the payload, and the stored identity remembers it for the reload
	rows()[0].querySelectorAll("button")[1].click();
	await settle();
	assert.deepEqual(fake.sent[fake.sent.length - 1], {
		msg: "join",
		payload: { name: "Bob", accountPassword: "pw", tableName: "House Table", spectator: true }
	});
	assert.equal(h.S.spectator, true, "the watch flag rides the state");
	assert.equal(h.local.getItem("spectator"), "1", "and the stored identity");

	// seated: the game view returns, and the header's Leave rises with it
	h.applyState(snap({ table: "High Table", sb: 25, bb: 50, players: [ seat("you", "Bob"), seat("ada", "Ada") ] }));
	h.render();
	assert.equal(h.$("lobby").hidden, true);
	assert.equal(h.$("main").hidden, false);
	assert.equal(h.$("player").hidden, false);
	assert.equal(h.$("tableInfo").textContent, "High Table  ·  blinds 25/50");

	// Leave clears the seat — the login's name stays: signing out is not a
	// button on the table's face
	h.$("leave").click();
	await settle();
	assert.ok(fake.sent.some(e => e.msg === "leave"));
	assert.equal(h.S.snapshot, null);
	assert.equal(h.S.tableName, "");
	assert.equal(h.S.playerName, "Bob", "the login's name stays");
	assert.equal(h.local.getItem("tableName"), null);
	assert.equal(h.local.getItem("playerName"), "Bob");
	assert.equal(h.local.getItem("spectator"), null, "the watch's flag goes with it");
	assert.equal(h.$("lobby").hidden, false);
	assert.equal(h.$("main").hidden, true);
	assert.equal(h.$("gate").hidden, true, "the logged-in player never sees the title page again");
});

test("lobby: a refused join leaves the in-memory resume where it was", async () => {
	let h = await harness();
	reset(h.S, { tableName: "" });
	h.initDom();

	h.applyTables([
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25 },
		{ name: "High Table", players: 3, status: "waiting", sb: 25, bb: 50 }
	]);
	h.render();
	let rows = () => [ ...h.$("lobbyList").children ];

	// the refused join (table-full, name-taken, bad-password alike — the ack
	// carries the word): the refused table's name must not stick in the
	// in-memory resume, or the reconnect's auto-resume lands on the table
	// that refused the seat and is refused again
	fake.reply = { ok: false, code: "table-full", message: "the table holds 9 players" };
	rows()[1].querySelector("button").click();
	await settle();
	assert.equal(h.S.tableName, "", "the refused table's name does not stick");
	assert.equal(h.S.spectator, false, "nor does the watch flag");
	assert.equal(h.local.getItem("tableName"), null, "and nothing was stored");

	// the accepted join's table rides the state, as ever
	fake.reply = null;
	rows()[1].querySelector("button").click();
	await settle();
	assert.equal(h.S.tableName, "High Table", "the accepted join's table rides the state");
	assert.equal(h.local.getItem("tableName"), "High Table", "and the stored identity");
});

test("lobby: the connected players stand in their own column, and the feeds stay out of it", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	h.applyTables([ { name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();

	// the panel stands beside the table list; an empty server reads the hint
	let panel = h.$("lobbyPlayers");
	assert.equal(panel.hidden, false);
	assert.equal(panel.children[0].className, "hint");
	assert.equal(panel.children[0].textContent, "Nobody connected yet…");

	h.applyPlayers([
		{ id: "dee", name: "Dee", table: "", status: "lobby" },
		{ id: "ada", name: "Ada", table: "House Table", status: "seated" },
		{ id: "cal", name: "Cal", table: "House Table", status: "seated" },
		{ id: "bob", name: "Bob", table: "High Table", status: "watching" }
	]);
	h.render();

	assert.equal(panel.children[0].textContent, "4 players connected");
	let rows = [ ...panel.querySelectorAll(".lobbyPlayer") ];
	assert.equal(rows.length, 4);
	assert.equal(rows[0].querySelector(".lobbyPlayerName").textContent, "Dee");
	assert.equal(rows[0].querySelector(".lobbyPlayerWhere").textContent, "in the lobby", "the browser's row reads the lobby where a table would");
	assert.equal(rows[1].querySelector(".lobbyPlayerName").textContent, "Ada");
	assert.equal(rows[1].querySelector(".lobbyPlayerWhere").textContent, "House Table");
	assert.equal(rows[2].querySelector(".lobbyPlayerWhere").textContent, "House Table", "a seated row reads plain — the sitter included");
	assert.equal(rows[3].querySelector(".lobbyPlayerWhere").textContent, "watching High Table");

	// the feeds belong to the table: the lobby stands in their place, the
	// chat window and the game log alike out of its way — and back with the
	// first snapshot
	assert.equal(h.$("feeds").hidden, true);

	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	assert.equal(h.$("lobby").hidden, true);
	assert.equal(h.$("feeds").hidden, false, "seated: the feeds come back");
});

test("lobby: the step-back re-browses — the browser takes its place on the lists", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// the leave's ack clears the seat back to the lobby screen, and with it
	// the window's place among the lists: the browse rides the stored pair,
	// so the server notes the browser's presence and the columns take it back
	h.applyState(snap({ players: [ seat("you", "You"), seat("ada", "Ada") ] }));
	h.render();
	fake.sent.length = 0;
	h.$("leave").click();
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "leave", "listTables" ], "the seat goes, then the window browses the lobby");
	assert.deepEqual(fake.sent[1].payload, { name: "You", accountPassword: "pw" }, "the pair rides the re-browse");
	assert.equal(h.S.tableName, "", "and the window stands in the lobby");

	// the pushed error steps back the same way: the kicked window lands on
	// the lobby screen with the same browse behind it
	h.applyState(snap({ players: [ seat("you", "You") ] }));
	h.render();
	fake.sent.length = 0;
	h.applyError({ code: "kicked", message: "the admin kicked you from the table" });
	await settle();
	assert.deepEqual(fake.sent.map(e => e.msg), [ "listTables" ], "the step-back rides the same browse");

	// an anonymous window holds nothing to note: the clearing stays silent
	reset(h.S, { playerName: "", playerPassword: "" });
	fake.sent.length = 0;
	h.clearTable();
	assert.equal(fake.sent.filter(e => e.msg === "listTables").length, 0, "the anonymous clearing emits nothing");
});

test("lobby: a locked table's row carries the padlock, and joining asks for the password", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	h.applyTables([
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25 },
		{ name: "VIP", players: 1, status: "waiting", sb: 10, bb: 25, locked: true }
	]);
	h.render();

	let rows = () => [ ...h.$("lobbyList").children ],
		nameCell = i => rows()[i].querySelector(".lobbyName");

	// the padlock rides the locked table's name; the open table's row stays bare
	assert.equal(nameCell(1).textContent, "🔒 VIP");
	assert.match(nameCell(1).title, /Password protected/);
	assert.equal(nameCell(0).textContent, "House Table");
	assert.equal(nameCell(0).title, "");

	// the click asks for the password, and the answer (trimmed) rides the
	// join — and is remembered: the next click of the same table rides it
	// without a second ask
	let prompts = [];
	h.dom.window.prompt = q => { prompts.push(q); return " s3cret "; };
	rows()[1].querySelector("button").click();
	await settle();
	assert.deepEqual(prompts, [ "Password for VIP?" ]);
	assert.deepEqual(fake.sent[fake.sent.length - 1], {
		msg: "join",
		payload: { name: "You", accountPassword: "pw", tableName: "VIP", password: "s3cret" }
	});

	rows()[1].querySelector("button").click();
	await settle();
	assert.equal(prompts.length, 1, "the remembered password rides without asking again");
	assert.equal(fake.sent[fake.sent.length - 1].payload.password, "s3cret");

	// a refused join forgets the remembered one: the next click asks anew
	fake.reply = { ok: false, code: "bad-password", message: "wrong password" };
	rows()[1].querySelector("button").click();
	await settle();
	assert.equal(prompts.length, 1, "the remembered one rides the refused join");
	fake.reply = null;
	rows()[1].querySelector("button").click();
	await settle();
	assert.equal(prompts.length, 2, "the refusal forgot it — the next click asks");
	assert.deepEqual(fake.sent[fake.sent.length - 1].payload.password, "s3cret");

	// a cancelled ask joins nothing — the Spec button walks the same path,
	// watch and seat alike
	h.S.tablePasswords = {};
	h.dom.window.prompt = () => null;
	let sentBefore = fake.sent.length;
	rows()[1].querySelectorAll("button")[1].click();
	await settle();
	assert.equal(fake.sent.length, sentBefore, "the cancelled ask joins nothing");
});

test("render: the escalating table's header carries its schedule", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	// minutes mode: the level, the next pair, and a countdown that ticks
	let at = Date.now() + 42000;
	h.applyState(snap({
		sb: 20, bb: 40,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		escalation: { unit: "minutes", every: 1, levels: [ [10, 25], [20, 40], [30, 60] ], level: 1, next: { sb: 30, bb: 60, at: at, hand: null } }
	}));
	h.render();

	let info = h.$("tableInfo");
	assert.equal(info.textContent, "House Table  ·  blinds 20/40  ·  level 2/3, next 30/60 in ");
	let tick = info.querySelector("[data-countdown]");
	assert.ok(tick, "the countdown rides the header");
	assert.equal(Number(tick.dataset.countdown), at);
	h.renderTimers();
	assert.equal(tick.textContent, "42s");

	// rounds mode: the next level's opening hand, no countdown
	h.applyState(snap({
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		escalation: { unit: "rounds", every: 2, levels: [ [10, 25], [20, 40] ], level: 0, next: { sb: 20, bb: 40, at: null, hand: 3 } }
	}));
	h.render();
	assert.equal(h.$("tableInfo").textContent, "House Table  ·  blinds 10/25  ·  level 1/2, next 20/40 at hand 3");
	assert.equal(h.$("tableInfo").querySelector("[data-countdown]"), null);

	// the schedule's end holds: the level count and nothing else
	h.applyState(snap({
		sb: 30, bb: 60,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		escalation: { unit: "rounds", every: 2, levels: [ [10, 25], [30, 60] ], level: 1, next: null }
	}));
	h.render();
	assert.equal(h.$("tableInfo").textContent, "House Table  ·  blinds 30/60  ·  level 2/2");

	// the lobby row's blinds cell carries the schedule as its title, and the
	// row itself cues the trigger beside the blinds
	reset(h.S);
	h.applyTables([ {
		name: "High Table", players: 1, status: "waiting", sb: 10, bb: 25,
		escalation: { unit: "minutes", every: 5, levels: [ [10, 25], [15, 30] ], level: 0, next: null }
	} ]);
	h.render();
	let blinds = h.$("lobbyList").querySelector(".lobbyBlinds");
	assert.equal(blinds.textContent, "blinds 10/25");
	assert.equal(blinds.title, "Escalates every 5 minutes: 10/25, 15/30");
	assert.equal(h.$("lobbyList").querySelector(".lobbyEsc").textContent, "↑5 minutes");

	// rounds read "↑2 rounds", and a one takes the singular
	h.applyTables([ {
		name: "High Table", players: 1, status: "waiting", sb: 10, bb: 25,
		escalation: { unit: "rounds", every: 2, levels: [ [10, 25], [15, 30] ], level: 0, next: null }
	} ]);
	h.render();
	assert.equal(h.$("lobbyList").querySelector(".lobbyEsc").textContent, "↑2 rounds");
	h.applyTables([ {
		name: "High Table", players: 1, status: "waiting", sb: 10, bb: 25,
		escalation: { unit: "minutes", every: 1, levels: [ [10, 25], [15, 30] ], level: 0, next: null }
	} ]);
	h.render();
	assert.equal(h.$("lobbyList").querySelector(".lobbyEsc").textContent, "↑1 minute");
	assert.equal(h.$("lobbyList").querySelector(".lobbyBlinds").title, "Escalates every 1 minute: 10/25, 15/30",
		"the schedule's title takes the singular too");

	// a static table's row and header stay bare
	h.applyTables([ { name: "House Table", players: 2, status: "inhand", sb: 10, bb: 25, escalation: null } ]);
	h.render();
	assert.equal(h.$("lobbyList").querySelector(".lobbyBlinds").title, "");
	assert.equal(h.$("lobbyList").querySelector(".lobbyEsc"), null, "a static table carries no cue");
});

test("lobby: the beat before the registry waits with a hint; updates re-render", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	h.applyTables([]);
	h.render();
	assert.match(h.$("lobbyList").textContent, /Waiting for the tables/);

	h.applyTables([ { name: "New Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();
	let rows = [ ...h.$("lobbyList").children ];
	assert.equal(rows.length, 1);
	assert.equal(rows[0].querySelector(".lobbyPlayers").textContent, "1 player");
	// no max in the registry: the table simply is not full
	assert.equal(rows[0].querySelector(".lobbyStatus").textContent, "waiting");
	assert.equal(rows[0].querySelector("button").disabled, false);
});

test("lobby: a full table shows the cap and gives up its Join button", async () => {
	let h = await harness();
	reset(h.S);
	h.initDom();

	h.applyTables([ { name: "Big Table", players: 9, max: 9, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();
	let row = h.$("lobbyList").children[0];
	assert.equal(row.querySelector(".lobbyStatus").textContent, "full");
	assert.equal(row.querySelector("button").disabled, true);
	assert.match(row.querySelector("button").title, /holds 9/);

	// the watch takes no seat, so its button never gives up — even at the cap
	let spec = row.querySelectorAll("button")[1];
	assert.equal(spec.textContent, "Spec");
	assert.equal(spec.disabled, false);

	// one seat short: the room's own status returns and the button works
	h.applyTables([ { name: "Big Table", players: 8, max: 9, status: "waiting", sb: 10, bb: 25 } ]);
	h.render();
	row = h.$("lobbyList").children[0];
	assert.equal(row.querySelector(".lobbyStatus").textContent, "waiting");
	assert.equal(row.querySelector("button").disabled, false);
});

test("timers: countdown labels tick down", async () => {
	let h = await harness();
	reset(h.S);

	h.applyState(snap({
		status: "inhand", turn: "you", turnEndsAt: Date.now() + 1500,
		players: [ seat("you", "You"), seat("ada", "Ada") ],
		you: { seat: 0, hand: [ "As", "Kh" ], legal: null }
	}));
	h.render();

	let cd = h.$("playerList").querySelector("[data-countdown]");
	assert.ok(cd);
	assert.equal(cd.getAttribute("role"), "timer", "the clock is a timer");
	assert.equal(cd.getAttribute("aria-label"), "Time left to act");
	h.renderTimers();
	assert.equal(cd.textContent, "2s", "rounds up");

	cd.dataset.countdown = String(Date.now() - 100);
	h.renderTimers();
	assert.equal(cd.textContent, "0s", "never negative");
});