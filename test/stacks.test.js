// test/stacks.test.js — the chip-stack store in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk entries),
// the set/save/load round trip, and the admin browser's list()/del()/clear()
// surface. Each store gets its own temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StackStore } = require("../server/stacks.js");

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
	assert.deepEqual(reloaded.list(), [ { id: "a0", chips: 100 }, { id: "p2", chips: 300 } ], "the removal reached the file");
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