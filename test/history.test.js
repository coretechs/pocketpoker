// test/history.test.js — the hand history store in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries), the note's semantics (what dirties, what the cap keeps), the
// newest-first list, the find, and the atomic flush. Each store gets its own
// temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { HistoryStore, HISTORY_KEEP } = require("../server/history.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-history-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "history.json");
}

// a minimal record with the fields the store's light validation reads
function record (table, round, extra) {
	return Object.assign({
		at: Date.now(),
		table: table,
		round: round,
		seed: 42,
		state: 7,
		deck: [ "2H", "3H" ],
		roster: [ { id: "a", name: "Ann", chips: 1000, away: false } ],
		events: [],
		hands: [ { id: "a", name: "Ann", hand: [ "AH", "KD" ] } ],
		result: { round: round, board: [], rank: null, pots: [], winners: [] }
	}, extra);
}

test("history: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	assert.deepEqual(store.historyList(), [], "an empty history lists as nothing");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("history: a corrupted file loads empty and the next note's save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new HistoryStore(file);
	assert.equal(store.history.length, 0, "corruption falls back to an empty history");

	assert.equal(store.noteHand(record("House Table", 1)), true);
	assert.equal(store.save(), true);

	let reloaded = new HistoryStore(file);
	assert.deepEqual(reloaded.historyList().map(e => [ e.table, e.round ]), [ [ "House Table", 1 ] ],
		"the rewrite is readable");
});

test("history: noteHand keeps the record whole, and only real notes dirty", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	let rec = record("High Table", 3, { state: null, events: [ { type: "action", who: "a", action: "call", to: null, timedOut: false } ] });
	assert.equal(store.noteHand(rec), true);
	assert.equal(store.history[0], rec, "the record rides whole — the replay's input");
	assert.equal(store.save(), true, "the note dirties the file");
	assert.equal(store.save(), false, "and the flush cleans the store");

	// junk notes are no notes, and never dirty: the fields the replay reads
	assert.equal(store.noteHand(null), false);
	assert.equal(store.noteHand("record"), false);
	assert.equal(store.noteHand({ at: Date.now() }), false, "an object without the fields is junk");
	assert.equal(store.noteHand(record("H", 1, { deck: "not a deck" })), false, "the deck must be an array");
	assert.equal(store.noteHand(record("H", 1, { roster: {} })), false, "the roster must be an array");
	assert.equal(store.noteHand(record("H", 1, { result: null })), false, "the result must be an object");
	assert.equal(store.noteHand(record("H", 1.5)), false, "the round must be whole");
	assert.equal(store.noteHand(record("", 1)), false, "a nameless table is no table");
	assert.equal(store.noteHand(record("H", 1, { seed: "x" })), false, "the seed must be a number");
	assert.equal(store.noteHand(record("H", 1, { state: "x" })), false, "the state must be a number or null");
	assert.equal(store.save(), false, "the junk left the store clean");
});

test("history: the notes reach the file and read back, junk entries filtered", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	store.noteHand(record("House Table", 1));
	store.noteHand(record("High Table", 2));
	store.save();

	let reloaded = new HistoryStore(file);
	assert.equal(reloaded.history.length, 2, "the notes survive the flush");
	assert.deepEqual(reloaded.historyList().map(e => [ e.table, e.round ]), [ [ "High Table", 2 ], [ "House Table", 1 ] ],
		"the list reads newest first; the file keeps oldest first");

	// a junk entry does not poison the rest
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.history.push({ at: 1 });
	data.history.push(null);
	data.history.push(record("Ghost", 9, { deck: [] }));   // valid shape, carried
	fs.writeFileSync(file, JSON.stringify(data));
	let third = new HistoryStore(file);
	assert.equal(third.history.length, 3, "the junk entries are filtered on load, the valid ones kept");
	assert.equal(third.find("Ghost", 9).at !== undefined, true);
});

test("history: find reads the newest match, or nothing", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	store.noteHand(record("House Table", 1));
	store.noteHand(record("High Table", 1));
	store.noteHand(record("House Table", 2));

	assert.equal(store.find("House Table", 1).round, 1);
	assert.equal(store.find("House Table", 2).round, 2);
	assert.equal(store.find("High Table", 1).table, "High Table");
	assert.equal(store.find("House Table", 3), null, "a hand that never settled is not found");
	assert.equal(store.find("Nowhere", 1), null, "an unknown table is not found");
	assert.equal(store.find("House Table", "1"), null, "the round must be whole");
	assert.equal(store.find("House Table"), null);
});

test("history: the history keeps the newest HISTORY_KEEP notes", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	for(let i = 0; i <= HISTORY_KEEP; i++) store.noteHand(record("House Table", i + 1));

	assert.equal(store.history.length, HISTORY_KEEP, "the oldest note fell off the front");
	assert.equal(store.history[0].round, 2, "the notes run from the first that fit");
	assert.equal(store.historyList()[0].round, HISTORY_KEEP + 1, "and the newest is the newest");
	assert.equal(store.find("House Table", 1), null, "the cap lets the oldest go");
});

test("history: the flush lands by rename, leaving no side file behind", t => {
	let file = tempFile(t);
	let store = new HistoryStore(file);

	store.noteHand(record("House Table", 1));
	assert.equal(store.save(), true);
	assert.equal(store.save(), false, "the flush cleans the store");

	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(data), [ "history" ], "the file carries the history alone");
	assert.deepEqual(data.history.map(e => [ e.table, e.round ]), [ [ "House Table", 1 ] ],
		"the file holds the history, oldest first");
	assert.equal(fs.existsSync(file + ".tmp"), false, "the side file renamed into place, nothing left behind");
});