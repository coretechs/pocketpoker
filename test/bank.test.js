// test/bank.test.js — the players' bank in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries, the shapes that carry no bank), the lazy grant, the buy-in's
// partial seat, the cash-out's credit, the reset's two halves, and the
// atomic flush. Each store gets its own temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { BankStore, GRANT } = require("../server/bank.js");

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-bank-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "bank.json");
}

test("bank: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	assert.equal(store.bank.size, 0, "an empty bank holds no entries");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("bank: a corrupted file loads empty and the next movement's save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new BankStore(file);
	assert.equal(store.bank.size, 0, "corruption falls back to an empty bank");

	store.buyIn("p0", "Ada");
	assert.equal(store.save(), true);

	let reloaded = new BankStore(file);
	assert.equal(reloaded.balanceOf("p0"), 0, "the grant minus the buy-in reads back");
});

test("bank: the first read grants — the balance always starts at the buy-in", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	assert.equal(store.balanceOf("p0", "Ada"), GRANT, "a first-time player's balance opens at the buy-in");
	assert.equal(store.balanceOf("p0"), GRANT, "and stays until a movement touches it");
	assert.equal(store.bank.get("p0").name, "Ada", "the entry keeps the name it was granted under");

	// a later read with a new name keeps the entry's name current — the
	// rename lands wherever the bank is read
	store.balanceOf("p0", "Ada II");
	assert.equal(store.bank.get("p0").name, "Ada II");
	store.balanceOf("p0");
	assert.equal(store.bank.get("p0").name, "Ada II", "a nameless read leaves the name alone");

	// a blank name is no name, the ledger's own rule
	store.balanceOf("p1", "   ");
	assert.equal(store.bank.get("p1").name, null);
});

test("bank: junk entries and shapes filter out on load", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, JSON.stringify({
		bank: {
			good: { at: 1, name: "Ada", balance: 250 },
			"no-balance": { at: 1, name: "Bob" },
			"negative": { at: 1, name: "Cy", balance: -5 },
			"junk": "Ada",
			"no-at": { name: "Dee", balance: 10 }
		}
	}));

	let store = new BankStore(file);
	assert.equal(store.bank.size, 2, "the junk entries filter out");
	assert.equal(store.balanceOf("good"), 250);
	assert.equal(store.balanceOf("no-at"), 10, "an entry without a time still reads");
	assert.equal(store.bank.get("no-at").at, null);

	// the shapes that carry no bank simply read empty
	fs.writeFileSync(file, JSON.stringify({ ledger: [] }));
	assert.equal(new BankStore(file).bank.size, 0);
	fs.writeFileSync(file, JSON.stringify({ bank: [] }));
	assert.equal(new BankStore(file).bank.size, 0);
	fs.writeFileSync(file, "[ 1, 2 ]");
	assert.equal(new BankStore(file).bank.size, 0);
});

test("bank: the buy-in seats min(balance, grant) and debits exactly that", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	assert.equal(store.buyIn("p0", "Ada"), 1000, "the fresh grant seats the full buy-in");
	assert.equal(store.balanceOf("p0"), 0, "and the bank empties to nothing");

	assert.equal(store.buyIn("p1", "Bob"), GRANT);
	store.credit("p1", 400, "Bob");
	assert.equal(store.buyIn("p1", "Bob"), 400, "a 400 balance seats the partial 400");
	assert.equal(store.balanceOf("p1"), 0);

	store.buyIn("p2", "Cy");   // the grant seats the full buy-in…
	assert.equal(store.buyIn("p2", "Cy"), 0, "…and the emptied balance seats at nothing — the short-stack rule's own");
	assert.equal(store.balanceOf("p2"), 0);

	// the cap holds the other way: a fatter balance still seats the buy-in
	store.credit("p3", 5000, "Dee");   // the grant opens at 1000, the credit rides on top
	assert.equal(store.balanceOf("p3"), 6000);
	assert.equal(store.buyIn("p3", "Dee"), GRANT, "a 6000 balance seats the buy-in, not the fortune");
	assert.equal(store.balanceOf("p3"), 5000, "the remainder stays in the bank");

	// the dirty flag's edges: the grant and the seat it funds dirty, and a
	// seat that moves no money on a standing entry leaves a saved store clean
	let clean = new BankStore(tempFile(t));
	clean.buyIn("x", "X");              // the grant, and the seat it funds
	clean.save();
	assert.equal(clean.dirty, false, "the flush clears the flag");
	assert.equal(clean.buyIn("x", "X"), 0, "the emptied balance seats nothing");
	assert.equal(clean.save(), false, "and a zero seat does not dirty the file");
});

test("bank: the credit rides the stack back — and forgives a missing entry", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	assert.equal(store.credit("p0", 250, "Ada"), GRANT + 250, "a credit with no entry opens one at the grant — every entry opens there — the credit riding on top");
	assert.equal(store.bank.get("p0").name, "Ada");

	store.credit("p0", 750, "Ada");
	assert.equal(store.balanceOf("p0"), GRANT + 1000, "and stacks onto it");

	// a junk credit moves nothing and reads the balance back
	assert.equal(store.credit("p0", 0, "Ada"), GRANT + 1000);
	assert.equal(store.credit("p0", -50, "Ada"), GRANT + 1000);
	assert.equal(store.credit("p0", NaN, "Ada"), GRANT + 1000);
	assert.equal(store.balanceOf("p0"), GRANT + 1000, "the junk credits changed nothing");
});

test("bank: the reset returns every player's wealth to the buy-in", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	// the three shapes of wealth: a seated player (bank emptied into the
	// stack beside them), an off-table fortune, and a player who bought in
	// and stands unseated (no stack, the bank at nothing)
	store.buyIn("seated", "Ann");
	store.credit("rich", 3000, "Bob");     // the grant opens at 1000, the credit rides on top: 4000
	store.buyIn("poor", "Cy");             // bank 0 after the seat

	let moved = store.resetAll(new Set([ "seated" ]));
	assert.equal(moved, 2, "the fortune returns and the unseated player's bank refills — the seated entry was already at its zero");
	assert.equal(store.balanceOf("seated"), 0, "the seated player's bank zeroes: the stack rides back beside it");
	assert.equal(store.balanceOf("rich"), GRANT, "the off-table fortune returns to the grant");
	assert.equal(store.balanceOf("poor"), GRANT, "the unseated player's wealth returns whole — no stack, so the bank carries it");

	// a reset that moves nothing leaves the file clean
	let clean = new BankStore(tempFile(t));
	clean.balanceOf("kept", "Dee");        // the grant, and nothing moved
	assert.equal(clean.resetAll(new Set()), 0, "the entry already sits where the reset puts an unseated player");
	assert.equal(clean.save(), true, "the grant's dirt flushes");
	assert.equal(clean.resetAll(new Set()), 0, "and the second reset moves nothing");
	assert.equal(clean.save(), false, "the clean store does not write");
});

test("bank: the flush lands whole by rename, and the list reads the entries", t => {
	let file = tempFile(t);
	let store = new BankStore(file);

	store.buyIn("p0", "Ada");
	store.credit("p1", 250, "Bob");   // the grant opens at 1000, the credit rides on top
	assert.equal(store.save(), true);
	assert.equal(fs.existsSync(file), true);
	assert.equal(fs.existsSync(file + ".tmp"), false, "the side file reaches the path by rename");

	// the document's shape: { bank: { id: entry } }, the entry whole
	let doc = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.ok(doc.bank && doc.bank.p0 && doc.bank.p1);
	assert.equal(doc.bank.p0.balance, 0);
	assert.equal(doc.bank.p1.balance, 1250);
	assert.equal(doc.bank.p0.name, "Ada");

	// the read-back carries the same money, and the list reads one row per
	// player, by name
	let reloaded = new BankStore(file);
	assert.equal(reloaded.balanceOf("p0"), 0);
	assert.equal(reloaded.balanceOf("p1"), 1250);
	assert.deepEqual(reloaded.list(), [ { id: "p0", name: "Ada", balance: 0 }, { id: "p1", name: "Bob", balance: 1250 } ]);
});