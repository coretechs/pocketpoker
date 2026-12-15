// test/replay.test.js — the recorded hand re-run by server/replay.js.
//
// Real TableRooms (lobby unit style, seeded) play hands — a plain all-call
// run, a mid-hand stand's dead money, a mid-hand sit-out fold — and every
// settled hand's record is replayed on a fresh table: the board, the raw
// hands, the winners, and the pots must come back exactly, and the
// replayed table's stacks must conserve the roster's. Different seeds
// diverge; a structurally bad record throws.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Lobby, DEFAULTS } = require("../server/lobby.js");
const { Sessions } = require("../server/connection.js");
const { HistoryStore } = require("../server/history.js");
const { replayHand, replaySteps } = require("../server/replay.js");

function fakeIo () {
	return { to: () => ({ emit: () => {} }), emit: () => {} };
}

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-replay-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "history.json");
}

// a lobby over a real history store, the file the records land in
function lobbyWith (t, seed) {
	let file = tempFile(t),
		store = new HistoryStore(file),
		lobby = new Lobby({ io: fakeIo(), sessions: new Sessions(), options: Object.assign({}, DEFAULTS), history: store });
	return { lobby: lobby, store: store, file: file, seed: seed };
}

// joinPlayer plus a bound session: the start gate counts connected seats
function seat (lobby, room, id, name) {
	let p = room.joinPlayer(id, name);
	lobby.deps.sessions.bind(id, name, "sock-" + id, room.name);
	return p;
}

// all-call/check drive through the room's own paths, to the hand's end
function driveRoom (room) {
	let guard = 0;
	while(room.status === "inhand" && !room.table.handOver && guard++ < 80) {
		let b = room.table.betting;
		if(!b || b.current < 0) break;
		let p = b.playerAt(b.current);
		if(!p || p.folded || p.allIn) break;
		let legal = b.legal(p.id);
		let res = room.applyAction(p.id, legal.check ? "check" : "call");
		assert.equal(res.ok, true, p.name + " acted");
	}
	assert.ok(room.table.handOver, "the hand ended");
}

// the room's newest settled record, read back through the file — the record
// the replay runs must survive the round trip whole
function recordedHand (store, file, room) {
	let round = room.table.round + 1;   // the record's round is the DISPLAY number
	let reloaded = new HistoryStore(file);
	let rec = reloaded.find(room.name, round);
	assert.ok(rec, "the settled hand is on the file");
	return rec;
}

// the replay's answer against the room's own settlement: board, raw hands,
// winners, and pots deep-equal, and the stacks conserving the roster
function assertReplayTrue (rec, room, label) {
	let replay = replayHand(rec);

	assert.deepEqual(replay.board, room.table.cards, label + ": the board");
	assert.deepEqual(replay.hands, room.table.players.map(p => p.hand), label + ": the raw hands");
	assert.deepEqual(replay.winners, room.lastResult.winners, label + ": the winners");
	assert.deepEqual(replay.pots, room.lastResult.pots, label + ": the pots");

	// the replayed table's money conserves the roster's: the surviving
	// stacks plus the stands' cash-outs are the whole the hand started with —
	// the dead money and the payouts folding back into the same sum
	let rosterTotal = rec.roster.reduce((s, r) => s + r.chips, 0),
		replayTotal = replay.chips.reduce((s, c) => s + c, 0) + replay.stood.reduce((s, c) => s + c, 0);
	assert.equal(replayTotal, rosterTotal, label + ": chip conservation on the replayed table");

	// and the record itself carries the replay's fuel
	assert.ok(Array.isArray(rec.events), label + ": the event stream");
	assert.equal(rec.deck.length, 52, label + ": the deck at the hand's start");
	assert.ok(isFinite(rec.state), label + ": the stream state");
	assert.ok(isFinite(rec.seed), label + ": the seed");
	return replay;
}

// the steps mirror the record: one snapshot per event, the deal first, the
// stages and the board never stepping back, and the walk ending settled —
// the final table matching the room's own
function assertStepsMirror (steps, rec, room, label) {
	assert.equal(steps.length, rec.events.length + 1, label + ": the deal plus one step per event");

	assert.equal(steps[0].event, null, label + ": the deal's step carries no event");
	assert.equal(steps[0].stage, 1, label + ": the deal sits on the preflop");
	assert.deepEqual(steps[0].board, [], label + ": the deal's board is empty");
	assert.ok(steps[0].players.some(p => p.wager === 25), label + ": the big blind's wager rides the deal step");

	for(let i = 1; i < steps.length; i++) {
		assert.ok(steps[i].stage >= steps[i - 1].stage, label + ": the stage never steps back at " + i);
		assert.ok(steps[i].board.length >= steps[i - 1].board.length, label + ": the board only grows at " + i);
	}

	let last = steps[steps.length - 1];
	assert.equal(last.event, rec.events[rec.events.length - 1], label + ": the last step ran the last event");
	assert.equal(last.over, true, label + ": the walk ends settled");
	assert.equal(last.turn, null, label + ": the settled hand holds no turn");
	assert.deepEqual(last.board, room.table.cards, label + ": the board");
	assert.deepEqual(last.players.map(p => p.chips), room.table.players.map(p => p.chips), label + ": the stacks");
}

test("replay: a plain all-call hand replays true", t => {
	let ctx = lobbyWith(t, 777),
		lobby = ctx.lobby;
	let room = lobby.getOrCreate("Replay", { seed: 777 });
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");

	assert.equal(room.beginHand(), true);
	assert.equal(room.table.round, 0, "the first hand is the record's round 1");
	driveRoom(room);
	assert.equal(room.status, "showdown");
	assert.equal(room.table.cards.length, 5, "the board ran out");

	let rec = recordedHand(ctx.store, ctx.file, room);
	assert.equal(rec.round, 1, "the record's round is the display number");
	assert.equal(rec.table, "Replay");
	assert.equal(rec.seed, 777);
	assert.deepEqual(rec.roster.map(r => [ r.id, r.name, r.chips ]), [ [ "a", "Ann", 1000 ], [ "b", "Bob", 1000 ], [ "c", "Cy", 1000 ] ]);
	assert.equal(rec.button, 0);
	assert.equal(rec.sb, 10);
	assert.equal(rec.bb, 25);
	// the all-call drive left its mark: every seat acted at least once
	assert.ok(rec.events.length >= 3, "the event stream carries the hand");
	rec.events.forEach(ev => assert.equal(ev.type, "action", "the plain drive is all actions"));

	assertReplayTrue(rec, room, "the plain hand");

	// and the same hand walked into its steps: the viewer's walk
	assertStepsMirror(replaySteps(rec), rec, room, "the plain hand's steps");
});

test("replay: a mid-hand stand replays true — the dead money rides the pot", t => {
	let ctx = lobbyWith(t, 4242),
		lobby = ctx.lobby;
	let room = lobby.getOrCreate("Stand", { seed: 4242 });
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");

	assert.equal(room.beginHand(), true);

	// the big blind stands mid-hand, before the action: the posted 25 become
	// dead money on the way out (the engine's stand, the room's evaluate)
	assert.equal(room.standUp("c"), true);
	assert.deepEqual(room.handEvents, [ { type: "stand", who: "c" } ], "the stand rides the event stream");

	driveRoom(room);
	assert.equal(room.status, "showdown");

	let rec = recordedHand(ctx.store, ctx.file, room);
	assert.equal(rec.events.length, 1 + rec.events.filter(e => e.type === "action").length, "the stand plus the drive");
	assert.deepEqual(rec.hands.map(h => h.name), [ "Ann", "Bob" ], "the leaver is gone from the settled hands");

	// the dead money's own arithmetic: the two live seats each commit 25,
	// the stander's 25 sit in the pot owning nobody — the pot is 75, and the
	// replayed table must pay it the same way. The stander's remaining 975
	// rides off as the cash-out, and the whole still conserves
	let replay = assertReplayTrue(rec, room, "the standing hand");
	assert.equal(replay.pots.reduce((s, p) => s + p.amount, 0), 75, "the dead money is in the pot");
	assert.deepEqual(replay.stood, [ 975 ], "the stander's stack cashes out, the posted 25 behind as dead money");
	assert.equal(rec.roster.length, 3, "the record's roster still holds the leaver's seat");

	// the steps mirror the stand: one snapshot per event, and the leaver's
	// seat gone from the step the stand event ran
	let steps = replaySteps(rec);
	assertStepsMirror(steps, rec, room, "the standing hand's steps");
	assert.equal(steps[1].event.type, "stand", "the first step after the deal is the stand");
	assert.equal(steps[1].players.length, 2, "the stand step drops the leaver's seat");
});

test("replay: a mid-hand sit-out fold replays true — both branches", t => {
	let ctx = lobbyWith(t, 99),
		lobby = ctx.lobby;
	let room = lobby.getOrCreate("SitFold", { seed: 99 });
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");

	assert.equal(room.beginHand(), true);

	// the off-turn branch: the sitter is not on lead, so the fold and the
	// street's repair ride as their own event
	let turn = room.table.betting.playerAt(room.table.betting.current).id;
	let sitter = [ "a", "b", "c" ].find(id => id !== turn);
	assert.equal(room.setAway(sitter, true).ok, true);
	assert.deepEqual(room.handEvents.filter(e => e.type === "fold"), [ { type: "fold", who: sitter } ],
		"the off-turn fold rides as a fold event");

	driveRoom(room);
	assert.equal(room.status, "showdown");

	let rec = recordedHand(ctx.store, ctx.file, room);
	assertReplayTrue(rec, room, "the off-turn sit-out fold");

	// and the on-turn branch: the toggle out on the seat's own turn rides as
	// the action it is
	let room2 = lobby.getOrCreate("SitFold2", { seed: 100 });
	seat(lobby, room2, "a", "Ann");
	seat(lobby, room2, "b", "Bob");
	seat(lobby, room2, "c", "Cy");

	assert.equal(room2.beginHand(), true);
	let turn2 = room2.table.betting.playerAt(room2.table.betting.current).id;
	assert.equal(room2.setAway(turn2, true).ok, true);
	assert.deepEqual(room2.handEvents.filter(e => e.type === "action" && e.action === "fold"), [ { type: "action", who: turn2, action: "fold", to: null, timedOut: false } ],
		"the on-turn fold rides as an action event");

	driveRoom(room2);
	let rec2 = recordedHand(ctx.store, ctx.file, room2);
	assertReplayTrue(rec2, room2, "the on-turn sit-out fold");
});

test("replay: different seeds diverge", t => {
	let ctx = lobbyWith(t),
		lobby = ctx.lobby;

	let deal = seed => {
		let room = lobby.getOrCreate("D" + seed, { seed: seed });
		seat(lobby, room, "a", "Ann");
		seat(lobby, room, "b", "Bob");
		room.beginHand();
		driveRoom(room);
		return room;
	};

	let one = deal(1),
		two = deal(2);
	assert.notDeepEqual(one.table.cards, two.table.cards, "different seeds deal different boards");
	assert.notDeepEqual(recordedHand(ctx.store, ctx.file, one).deck, recordedHand(ctx.store, ctx.file, two).deck,
		"…and the decks at the hand's starts differ");
});

test("replay: a structurally bad record throws", () => {
	assert.throws(() => replayHand(null), /not a record/);
	assert.throws(() => replayHand({}), /not a record|no table/);
	assert.throws(() => replayHand({ table: "T", sb: 10, bb: 25, seed: 1, state: 0, deck: [ "2H" ], roster: [], events: [], round: 1, button: 0 }), /deck/);
	assert.throws(() => replayHand({ table: "T", sb: 10, bb: 25, seed: 1, state: 0, deck: new Array(52), roster: [], events: null, round: 1, button: 0 }), /events/);
	assert.throws(() => replayHand({ table: "T", sb: 10, bb: 25, seed: 1, state: 0, deck: new Array(52), roster: [ { id: 5 } ], events: [], round: 1, button: 0 }), /roster/);
	assert.throws(() => replayHand({ table: "T", sb: 10, bb: 25, seed: 1, state: 0, deck: new Array(52), roster: [], events: [], round: 0, button: 0 }), /round/);
});