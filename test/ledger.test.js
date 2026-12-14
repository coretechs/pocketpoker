// test/ledger.test.js — the admin's chip ledger in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries, the older shapes that carry no ledger), the note's semantics
// (what dirties, what the entry keeps), the newest-first list, the cap,
// and the atomic flush. Each store gets its own temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LedgerStore, LEDGER_KEEP } = require("../server/ledger.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-ledger-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "ledger.json");
}

test("ledger: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new LedgerStore(file);

	assert.deepEqual(store.ledgerList(), [], "an empty ledger lists as nothing");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("ledger: a corrupted file loads empty and the next note's save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new LedgerStore(file);
	assert.equal(store.ledger.length, 0, "corruption falls back to an empty ledger");

	store.noteChange("p0", 1000, 950, "Ada");
	assert.equal(store.save(), true);

	let reloaded = new LedgerStore(file);
	assert.deepEqual(reloaded.ledgerList().map(e => [ e.playerId, e.from, e.to ]), [ [ "p0", 1000, 950 ] ],
		"the rewrite is readable");
});

test("ledger: noteChange keeps the walk, the name, the table, and the time — and dirties", t => {
	let file = tempFile(t);
	let store = new LedgerStore(file);

	assert.equal(store.noteChange("p0", 1000, 2500, "Ada", "House Table"), true);
	assert.equal(store.noteChange("p1", undefined, 90), true, "a from with no stack reads as none");
	assert.equal(store.noteChange("p0", 2500, 2500, null, "High Table"), true, "a same-value note is still a note");

	// the entry keeps what the note carried: the time, the id, the name
	// (trimmed), the table, the before and the after — and the list reads
	// newest first
	let [ first, second, third ] = store.ledgerList();
	assert.deepEqual({ playerId: first.playerId, table: first.table, name: first.name, from: first.from, to: first.to },
		{ playerId: "p0", table: "High Table", name: null, from: 2500, to: 2500 });
	assert.deepEqual({ playerId: second.playerId, table: second.table, name: second.name, from: second.from, to: second.to },
		{ playerId: "p1", table: null, name: null, from: null, to: 90 }, "the plant reads from nothing");
	assert.deepEqual({ playerId: third.playerId, table: third.table, name: third.name, from: third.from, to: third.to },
		{ playerId: "p0", table: "House Table", name: "Ada", from: 1000, to: 2500 }, "the override, oldest of the three");
	assert.ok(first.at > 0 && second.at >= first.at, "every note carries its time");

	// junk notes are no notes, and never dirty
	assert.equal(store.noteChange("nobody", 0, -5), false, "a junk to is no note");
	assert.equal(store.noteChange("", 0, 5), false, "an empty id is no note");
	assert.equal(store.noteChange(null, 0, 5), false);
	assert.equal(store.save(), true, "the three real notes flush");

	// a nameless note carries no name; a blank one is no name either — and a
	// table rides the same rule
	store.noteChange("p2", 100, 200, "  Bob  ", "  High Table  ");
	store.noteChange("p3", 100, 200, "   ", "   ");
	let [ blanked, named ] = store.ledgerList();   // newest first: p3, then p2
	assert.equal(named.name, "Bob", "the name travels trimmed");
	assert.equal(named.table, "High Table", "the table travels trimmed");
	assert.equal(blanked.name, null, "a blank name is no name");
	assert.equal(blanked.table, null, "a blank table is no table");
});

test("ledger: the notes reach the file and read back, junk entries filtered", t => {
	let file = tempFile(t);
	let store = new LedgerStore(file);

	store.noteChange("p0", 1000, 2500, "Ada", "House Table");
	store.noteChange("p1", 1000, 700, "Bob", "High Table");
	store.save();

	let reloaded = new LedgerStore(file);
	assert.equal(reloaded.ledger.length, 2, "the notes survive the flush");
	assert.deepEqual(reloaded.ledgerList().map(e => [ e.playerId, e.table, e.name, e.from, e.to ]), [
		[ "p1", "High Table", "Bob", 1000, 700 ],
		[ "p0", "House Table", "Ada", 1000, 2500 ]
	]);

	// a junk entry does not poison the rest
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.ledger.push({ playerId: "junk" });
	data.ledger.push(null);
	fs.writeFileSync(file, JSON.stringify(data));
	assert.equal(new LedgerStore(file).ledger.length, 2, "the junk entries are filtered on load");
});

test("ledger: the older shapes carry no ledger, and the next note's save rewrites", t => {
	let file = tempFile(t);

	// the { stacks, ledger } documents of the stacks-file era: the stacks
	// section is dropped — there are no settled stacks to keep — but a
	// ledger the document carries still reads
	fs.writeFileSync(file, JSON.stringify({
		stacks: { p0: { name: "Ada", chips: 300 } },
		ledger: [ { at: 5, playerId: "p0", from: 300, to: 400 } ]
	}));
	let store = new LedgerStore(file);
	assert.equal(store.ledger.length, 1, "the carried ledger reads");

	store.noteChange("p0", 400, 500);
	store.save();
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(data), [ "ledger" ], "the rewrite is the ledger alone");
	assert.deepEqual(data.ledger.map(e => [ e.playerId, e.from, e.to ]), [ [ "p0", 300, 400 ], [ "p0", 400, 500 ] ]);

	// the flat v1 maps: no ledger in them at all, and the file is rewritten whole
	fs.writeFileSync(file, JSON.stringify({ a: 300, bad: "x" }));
	let flat = new LedgerStore(file);
	assert.equal(flat.ledger.length, 0, "a flat map carries no ledger");
	flat.noteChange("a", 300, 400);
	flat.save();
	data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(data), [ "ledger" ], "the v1 file is rewritten whole");
	assert.deepEqual(data.ledger.map(e => [ e.playerId, e.from, e.to ]), [ [ "a", 300, 400 ] ]);

	// and an array is nothing at all
	fs.writeFileSync(file, JSON.stringify([ 1, 2, 3 ]));
	assert.equal(new LedgerStore(file).ledger.length, 0);
});

test("ledger: the ledger keeps the newest LEDGER_KEEP notes", t => {
	let file = tempFile(t);
	let store = new LedgerStore(file);

	for(let i = 0; i <= LEDGER_KEEP; i++) store.noteChange("p" + i, i, i + 1);

	assert.equal(store.ledger.length, LEDGER_KEEP, "the oldest note fell off the front");
	assert.equal(store.ledger[0].playerId, "p1", "the notes run from the first that fit");
	assert.equal(store.ledgerList()[0].playerId, "p" + LEDGER_KEEP, "and the newest is the newest");
});

test("ledger: the flush lands by rename, leaving no side file behind", t => {
	let file = tempFile(t);
	let store = new LedgerStore(file);

	store.noteChange("p0", 1000, 2500, "Ada");
	assert.equal(store.save(), true);
	assert.equal(store.save(), false, "the flush cleans the store");

	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(data.ledger.map(e => [ e.playerId, e.name, e.from, e.to ]), [ [ "p0", "Ada", 1000, 2500 ] ],
		"the file holds the ledger, oldest first");
	assert.equal(fs.existsSync(file + ".tmp"), false, "the side file renamed into place, nothing left behind");
});