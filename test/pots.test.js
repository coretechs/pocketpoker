// test/pots.test.js — side-pot construction units.

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPots } = require("../engine/pots.js");

test("buildPots: single commitment level — one main pot", () => {
	let pots = buildPots([
		{ idx: 0, total: 100, folded: false },
		{ idx: 1, total: 100, folded: false },
		{ idx: 2, total: 100, folded: false }
	]);
	assert.equal(pots.length, 1);
	assert.equal(pots[0].amount, 300);
	assert.deepEqual(pots[0].eligible, [0, 1, 2]);
});

test("buildPots: side pots from an all-in ladder", () => {
	let pots = buildPots([
		{ idx: 0, total: 100, folded: false },
		{ idx: 1, total: 100, folded: false },
		{ idx: 2, total: 500, folded: false }
	]);
	assert.equal(pots.length, 2);
	assert.equal(pots[0].amount, 300, "main pot: 100 x 3");
	assert.deepEqual(pots[0].eligible, [0, 1, 2]);
	assert.equal(pots[1].amount, 400, "side pot: (500 - 100) x 1");
	assert.deepEqual(pots[1].eligible, [2]);
});

test("buildPots: folded players fund pots but cannot win them", () => {
	let pots = buildPots([
		{ idx: 0, total: 300, folded: false },
		{ idx: 1, total: 300, folded: true },
		{ idx: 2, total: 100, folded: false }
	]);
	assert.equal(pots.length, 2);
	assert.equal(pots[0].amount, 300, "main pot: 100 x 3");
	assert.deepEqual(pots[0].eligible, [0, 2], "the folder funds but cannot win");
	assert.equal(pots[1].amount, 400, "side pot: (300 - 100) x 2, folder included");
	assert.deepEqual(pots[1].eligible, [0]);
});

test("buildPots: dead money folds into the pot below", () => {
	// P2 folded after committing above every live player's total
	let pots = buildPots([
		{ idx: 0, total: 100, folded: false },
		{ idx: 1, total: 100, folded: false },
		{ idx: 2, total: 500, folded: true }
	]);
	assert.equal(pots.length, 1);
	assert.equal(pots[0].amount, 700);
	assert.deepEqual(pots[0].eligible, [0, 1]);
});

test("buildPots: three-level ladder", () => {
	let pots = buildPots([
		{ idx: 0, total: 50, folded: false },
		{ idx: 1, total: 200, folded: false },
		{ idx: 2, total: 200, folded: true },
		{ idx: 3, total: 500, folded: false }
	]);
	// levels: 50, 200, 500
	assert.equal(pots.length, 3);
	assert.equal(pots[0].amount, (50 - 0) * 4, "everyone funds the first 50");
	assert.deepEqual(pots[0].eligible, [0, 1, 3]);
	assert.equal(pots[1].amount, (200 - 50) * 3, "three players reach 200");
	assert.deepEqual(pots[1].eligible, [1, 3], "P0 only committed 50");
	assert.equal(pots[2].amount, (500 - 200) * 1);
	assert.deepEqual(pots[2].eligible, [3]);
});

test("buildPots: empties and zero commitments", () => {
	assert.deepEqual(buildPots([]), []);
	assert.deepEqual(buildPots([
		{ idx: 0, total: 0, folded: false },
		{ idx: 1, total: 0, folded: true }
	]), []);
});