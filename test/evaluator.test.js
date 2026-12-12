// test/evaluator.test.js — hand ranking units: rankHand, bestRank, getCombos.

const test = require("node:test");
const assert = require("node:assert/strict");
const { rankHand, bestRank, getCombos, handRanks } = require("../engine/evaluator.js");

test("rankHand: every hand type", () => {
	assert.deepEqual(rankHand(["2H", "4D", "7S", "9C", "QS"]), [ "High card", 1 + 4 + 32 + 128 + 1024 ]);
	assert.deepEqual(rankHand(["7H", "7S", "4D", "9C", "QS"]), [ "Pair", [ 32, 4 + 128 + 1024 ]]);
	assert.deepEqual(rankHand(["7H", "7S", "4D", "4C", "QS"]), [ "Two pair", [ 32, 4, 1024 ]]);
	assert.deepEqual(rankHand(["7H", "7S", "7D", "4C", "QS"]), [ "Three of a kind", [ 32, 4 + 1024 ]]);
	assert.deepEqual(rankHand(["5H", "6D", "7S", "8C", "9H"]), [ "Straight", 8 + 16 + 32 + 64 + 128 ]);
	assert.deepEqual(rankHand(["2H", "5H", "9H", "JH", "KH"]), [ "Flush", 1 + 8 + 128 + 512 + 2048 ]);
	assert.deepEqual(rankHand(["7H", "7S", "7D", "4C", "4S"]), [ "Full house", [ 32, 4 ]]);
	assert.deepEqual(rankHand(["7H", "7S", "7D", "7C", "QS"]), [ "Four of a kind", [ 32, 1024 ]]);
	assert.deepEqual(rankHand(["5H", "6H", "7H", "8H", "9H"]), [ "Straight flush", 8 + 16 + 32 + 64 + 128 ]);
});

test("rankHand: wheel straight loses to 6-high", () => {
	let wheel = rankHand(["AH", "2D", "3S", "4C", "5H"]),
		sixHigh = rankHand(["2H", "3D", "4S", "5C", "6H"]);
	assert.equal(wheel[0], "Straight");
	assert.ok(sixHigh[1] > wheel[1], "6-high straight outscores the wheel");
});

test("rankHand: wheel straight flush", () => {
	let ws = rankHand(["AH", "2H", "3H", "4H", "5H"]);
	assert.equal(ws[0], "Straight flush");
});

test("rankHand: fold passes through", () => {
	assert.deepEqual(rankHand(["Fold", 0]), ["Fold", 0]);
	assert.deepEqual(rankHand([]), []);
});

test("rankHand: hand type ordering", () => {
	let types = [ "High card", "Pair", "Two pair", "Three of a kind", "Straight", "Flush", "Full house", "Four of a kind", "Straight flush" ];
	for(let i = 1; i < types.length; i++) {
		assert.ok(handRanks[types[i]] > handRanks[types[i-1]], types[i] + " > " + types[i-1]);
	}
	assert.ok(handRanks["Sitting out"] < handRanks["Fold"]);
});

test("bestRank: single and empties", () => {
	assert.deepEqual(bestRank([]), [ ["Sitting out", -1], [] ]);
	let r = bestRank([[ "Pair", [ 8, 100 ]]]);
	assert.equal(r[0][0], "Pair");
	assert.deepEqual(r[1], [0]);
});

test("bestRank: fold loses to high card", () => {
	let r = bestRank([[ "Fold", 0 ], [ "High card", 500 ], [ "Fold", 0 ]]);
	assert.equal(r[0][0], "High card");
	assert.deepEqual(r[1], [1]);
});

test("bestRank: sitting out loses to everything", () => {
	let r = bestRank([[ "Sitting out", -1 ], [ "High card", 500 ], [ "Sitting out", -1 ]]);
	assert.equal(r[0][0], "High card");
	assert.deepEqual(r[1], [1]);
});

test("bestRank: two pair tie-breaks (high pair, then low pair, then kicker)", () => {
	let a = [ "Two pair", [ 2048, 1024, 5 ]],  // KKQQ + 5
		b = [ "Two pair", [ 2048, 512, 9 ]],   // KKJJ + 9
		c = [ "Two pair", [ 1024, 512, 4096 ]]; // QQJJ + A
	let r = bestRank([b, a]);
	assert.equal(r[0], a, "higher low pair wins even when listed second");
	assert.deepEqual(r[1], [1]);
	r = bestRank([ [ "Two pair", [ 1024, 512, 1 ]], c ]);
	assert.equal(r[0], c, "higher kicker wins");
});

test("bestRank: last-index hand wins ties against earlier equals", () => {
	let r = bestRank([[ "Pair", [ 8, 100 ]], [ "Pair", [ 8, 100 ]]]);
	assert.deepEqual(r[1].sort((x, y) => x - y), [0, 1]);
});

test("bestRank: higher category beats lower regardless of position", () => {
	let r = bestRank([[ "Flush", 9000 ], [ "Pair", [ 4096, 1 ]] ]);
	assert.equal(r[0][0], "Flush");
});

test("getCombos: C(7,5)=21, nothing under 5", () => {
	let seven = [ "1", "2", "3", "4", "5", "6", "7" ];
	assert.equal(getCombos(seven).length, 21);
	assert.equal(getCombos(seven.slice(0, 5)).length, 1);
	assert.deepEqual(getCombos([ "1", "2" ]), []);
	assert.equal(getCombos([]).length, 0);
});