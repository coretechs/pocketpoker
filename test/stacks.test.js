// test/stacks.test.js — the chip-stack store in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries, the old flat v1 shape), the set/save/load round trip with names,
// the admin ledger (notes, persistence, the cap, what outlives what), and
// the admin browser's list()/del()/clear() surface. Each store gets its own
// temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StackStore, LEDGER_KEEP } = require("../server/stacks.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-stacks-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "stacks.json");
}

test("stacks: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	assert.equal(store.get("p0"), undefined);
	assert.equal(store.stacks.size, 0);
	assert.deepEqual(store.list(), [], "an empty file lists as nothing");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("stacks: a corrupted file loads empty and the next save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new StackStore(file);
	assert.equal(store.stacks.size, 0, "corruption falls back to an empty registry");

	store.set("p0", 950);
	assert.equal(store.save(), true);

	let reloaded = new StackStore(file);
	assert.equal(reloaded.get("p0"), 950, "the rewrite is readable");
});

test("stacks: set/save/load round-trips and unchanged values do not dirty", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	assert.equal(store.set("p0", 1200), true);
	assert.equal(store.set("p1", 800), true);
	assert.equal(store.save(), true);

	let reloaded = new StackStore(file);
	assert.equal(reloaded.get("p0"), 1200);
	assert.equal(reloaded.get("p1"), 800);

	assert.equal(store.set("p0", 1200), false, "the same stack is not a change");
	assert.equal(store.save(), false, "nothing dirty, nothing written");
});

test("stacks: list sorts by id, and del removes, dirties, and persists", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	assert.equal(store.del("nope"), false, "an unknown id is not a removal");
	assert.equal(store.save(), false, "a failed del does not dirty");

	store.set("p2", 300);
	store.set("p1", 700);
	store.set("a0", 100);
	assert.deepEqual(store.list().map(e => e.id), [ "a0", "p1", "p2" ], "the list is sorted by id");
	assert.deepEqual(store.list().map(e => e.chips), [ 100, 700, 300 ]);

	assert.equal(store.del("p1"), true);
	assert.equal(store.get("p1"), undefined);
	assert.equal(store.save(), true);

	let reloaded = new StackStore(file);
	assert.deepEqual(reloaded.list(), [
		{ id: "a0", name: null, chips: 100 },
		{ id: "p2", name: null, chips: 300 }
	], "the removal reached the file");
});

test("stacks: clear wipes every entry and persists", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	store.set("p0", 950);
	store.set("p1", 1000);
	store.save();

	assert.equal(store.clear(), true);
	assert.equal(store.get("p0"), undefined);
	assert.deepEqual(store.list(), [], "the list empties");

	assert.equal(store.save(), true, "the wipe reaches the disk");

	let reloaded = new StackStore(file);
	assert.deepEqual(reloaded.list(), [], "the reloaded file is empty");

	assert.equal(store.clear(), false, "an empty clear dirties nothing");
	assert.equal(store.save(), false);
});

test("stacks: junk entries are rejected on set and filtered on load", t => {
	let file = tempFile(t);

	assert.equal(new StackStore(file).set("p0", -5), false, "negative stacks are rejected");
	assert.equal(new StackStore(file).set("p1", "900"), false, "non-numbers are rejected");
	assert.equal(new StackStore(file).set("", 100), false, "empty ids are rejected");
	assert.equal(fs.existsSync(file), false, "rejects never dirty the store");

	fs.writeFileSync(file, JSON.stringify({ good: 300, bad: "x", neg: -1, nul: null, arr: [ 1 ] }));
	let store = new StackStore(file);
	assert.equal(store.stacks.size, 1, "only the valid entry survives");
	assert.equal(store.get("good"), 300);

	fs.writeFileSync(file, JSON.stringify([ 1, 2, 3 ]));
	assert.equal(new StackStore(file).stacks.size, 0, "an array is not a stack map");
});

test("stacks: the old flat shape loads nameless and the next save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, JSON.stringify({ a: 300, bad: "x" }));

	let store = new StackStore(file);
	assert.equal(store.stacks.size, 1, "only the valid v1 entry survives");
	assert.equal(store.get("a"), 300);
	assert.equal(store.nameOf("a"), null, "a v1 entry carries no name");

	store.set("a", 300, "Ada");
	assert.equal(store.save(), true, "the name is a change worth flushing");

	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(data.stacks, { a: { name: "Ada", chips: 300 } }, "the rewrite is the current shape");
	assert.deepEqual(data.ledger, [], "and carries the empty ledger");

	let reloaded = new StackStore(file);
	assert.equal(reloaded.nameOf("a"), "Ada", "the rewritten file reads back");
});

test("stacks: names ride the entries — set, kept, and updated", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	store.set("p0", 950, "Ada");
	assert.equal(store.nameOf("p0"), "Ada");
	assert.deepEqual(store.list(), [ { id: "p0", name: "Ada", chips: 950 } ]);

	// a nameless set keeps the name the entry holds; a named one replaces it
	store.set("p0", 950);
	assert.equal(store.nameOf("p0"), "Ada", "the nameless set keeps the name");
	assert.equal(store.set("p0", 950), false, "…and dirties nothing");
	store.set("p0", 950, "Ada L.");
	assert.equal(store.set("p0", 950, "Ada L."), false, "the same name is not a change");
	store.set("p1", 100, "  Bob  ");
	assert.equal(store.nameOf("p1"), "Bob", "the name travels trimmed");
	store.set("p2", 200, "   ");
	assert.equal(store.nameOf("p2"), null, "a blank name is no name");

	store.save();
	let reloaded = new StackStore(file);
	assert.equal(reloaded.nameOf("p0"), "Ada L.", "the names reach the file");
	assert.equal(reloaded.get("p1"), 100);
});

test("stacks: the ledger notes the admin's changes and outlives del and clear", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	store.set("p0", 1000, "Ada");
	store.set("ghost", 40);
	store.save();

	assert.equal(store.noteChange("p0", 1000, 2500), true);
	assert.equal(store.noteChange("ghost", undefined, 90), true, "a plant's from is no stack at all");
	assert.equal(store.noteChange("p0", 2500, 2500), true, "a same-value note is still a note");
	assert.equal(store.noteChange("nobody", 0, -5), false, "a junk to is no note");
	assert.equal(store.noteChange("", 0, 5), false, "an empty id is no note");

	let [ first, second, third ] = store.ledgerList();   // newest first
	assert.deepEqual({ playerId: first.playerId, name: first.name, from: first.from, to: first.to },
		{ playerId: "p0", name: "Ada", from: 2500, to: 2500 });
	assert.deepEqual({ playerId: second.playerId, name: second.name, from: second.from, to: second.to },
		{ playerId: "ghost", name: null, from: null, to: 90 }, "the ghost's plant reads from nothing");
	assert.deepEqual({ playerId: third.playerId, name: third.name, from: third.from, to: third.to },
		{ playerId: "p0", name: "Ada", from: 1000, to: 2500 }, "the override, oldest of the three");
	assert.ok(first.at > 0, "every note carries its time");

	// the ledger reaches the file and reads back, junk and all filtered out
	store.save();
	let reloaded = new StackStore(file);
	assert.equal(reloaded.ledger.length, 3, "the notes survive the flush");
	assert.deepEqual(reloaded.ledgerList().map(e => e.to), [ 2500, 90, 2500 ]);

	// a junk ledger entry does not poison the rest
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.ledger.push({ playerId: "junk" });
	fs.writeFileSync(file, JSON.stringify(data));
	assert.equal(new StackStore(file).ledger.length, 3, "the junk entry is filtered on load");

	// del and clear take the stacks, never the ledger: the history outlives
	// the file's contents
	assert.equal(store.del("p0"), true);
	assert.equal(store.clear(), true);
	assert.equal(store.ledger.length, 3, "the ledger outlives the wipe");
	store.save();

	let wiped = new StackStore(file);
	assert.equal(wiped.stacks.size, 0);
	assert.equal(wiped.ledger.length, 3, "…on disk too");
});

test("stacks: the ledger keeps the newest LEDGER_KEEP notes", t => {
	let file = tempFile(t);
	let store = new StackStore(file);

	for(let i = 0; i <= LEDGER_KEEP; i++) {
		store.set("p" + i, i);
		store.noteChange("p" + i, i, i + 1);
	}

	assert.equal(store.ledger.length, LEDGER_KEEP, "the oldest note fell off the front");
	assert.equal(store.ledger[0].playerId, "p1", "the notes run from the first that fit");
	assert.equal(store.ledgerList()[0].playerId, "p" + LEDGER_KEEP, "and the newest is the newest");
});