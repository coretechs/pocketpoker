// test/pins.test.js — the name registry in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries, a non-object pins), the claim's semantics (claim-once, the
// owner kept, the claim dirtying), the constant-time check against the
// hash, the absence of a cap, and the atomic flush. Each store gets its
// own temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PinStore, hash } = require("../server/pins.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-pins-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "pins.json");
}

test("pins: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new PinStore(file);

	assert.equal(store.has("Ada"), false, "an empty registry knows no owners");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("pins: a corrupted file loads empty and the next claim's save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new PinStore(file);
	assert.deepEqual(store.pins, {}, "corruption falls back to an empty registry");

	store.claim("Ada", "1234");
	assert.equal(store.save(), true);

	let reloaded = new PinStore(file);
	assert.equal(reloaded.has("Ada"), true, "the rewrite is readable");
	assert.equal(reloaded.check("Ada", "1234"), true);
});

test("pins: claim is claim-once — the owner kept, the digits never at rest", t => {
	let file = tempFile(t);
	let store = new PinStore(file);

	assert.equal(store.claim("Ada", "1234"), true, "the first claim takes the name");
	assert.equal(store.claim("Ada", "9999"), false, "the taken name keeps its owner");
	assert.equal(store.claim("Bob", "0421"), true);

	assert.equal(store.check("Ada", "1234"), true, "the owner's proof answers");
	assert.equal(store.check("Ada", "9999"), false, "a stranger's does not");
	assert.equal(store.check("Ada", "123"), false, "nor a pin off its four digits");
	assert.equal(store.check("Cal", "1234"), false, "an unknown name has no proof to give");

	// the file carries the hash, never the digits: the claim time rides too
	assert.equal(store.save(), true);
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.equal(data.pins.Ada.pin, hash("1234"), "the claim rests as the sha256 hex");
	assert.notEqual(data.pins.Ada.pin, "1234");
	assert.ok(isFinite(data.pins.Ada.at), "the claim carries its time");
	assert.equal(Object.keys(data.pins).length, 2);
});

test("pins: no cap — the registry is a set of owners, not an archive", t => {
	let file = tempFile(t);
	let store = new PinStore(file);

	for(let i = 0; i < 600; i++) store.claim("Player" + i, "12" + String(i % 100).padStart(2, "0"));
	assert.equal(Object.keys(store.pins).length, 600, "every claim stands — nothing falls off");
	assert.equal(store.check("Player599", "1299"), true);
});

test("pins: the flush lands by rename, and a clean reload reads the claims back", t => {
	let file = tempFile(t);
	let store = new PinStore(file);

	store.claim("Ada", "1234");
	assert.equal(store.save(), true);
	assert.equal(store.save(), false, "a clean store does not write again");
	assert.equal(fs.existsSync(file + ".tmp"), false, "the side file renamed into place");

	let reloaded = new PinStore(file);
	assert.equal(reloaded.has("Ada"), true);
	assert.equal(reloaded.check("Ada", "1234"), true);
	assert.equal(reloaded.check("Ada", "4321"), false);
});

test("pins: junk on load filters out — good entries stand", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, JSON.stringify({
		pins: {
			Good: { at: 1000, pin: hash("4321") },
			Array: [ 1, 2 ],
			NoTime: { pin: hash("1111") },
			ShortPin: { at: 1000, pin: "abc" },
			Empty: null,
			BadName: undefined
		}
	}));

	let store = new PinStore(file);
	assert.deepEqual(Object.keys(store.pins), [ "Good" ], "the junk filters out, the good stands");
	assert.equal(store.check("Good", "4321"), true);
});

test("pins: shapes without a pins map load empty", t => {
	let file = tempFile(t);

	fs.writeFileSync(file, JSON.stringify([ 1, 2, 3 ]));
	assert.deepEqual(new PinStore(file).pins, {}, "an array document carries no pins");

	fs.writeFileSync(file, JSON.stringify({ pins: [ "Ada" ] }));
	assert.deepEqual(new PinStore(file).pins, {}, "an array pins map carries no pins");

	fs.writeFileSync(file, "{}");
	assert.deepEqual(new PinStore(file).pins, {}, "an empty document carries no pins");
});