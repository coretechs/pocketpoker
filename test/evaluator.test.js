// test/evaluator.test.js — hand ranking units: rankHand, bestRank, getCombos.

const test = require("node:test");
const assert = require("node:assert/strict");
const { rankHand, bestRank, getCombos, describeHand, handRanks } = require("../engine/evaluator.js");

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

test("rankHand: two pairs and trips in one set — the full house fills with the higher pair", () => {
	// the belt for a future 6–7-card caller (every call site today feeds ≤5):
	// the trips "7" walks after both pairs ("4", "6") — the house's pair
	// component must be the sixes, not the lower fours
	assert.deepEqual(rankHand(["7H", "7S", "7D", "4C", "4S", "6H", "6S"]), [ "Full house", [ 32, 16 ]]);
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

test("rankHand: wheel straight flush loses to a 7-high straight flush", () => {
	let wheel = rankHand(["AH", "2H", "3H", "4H", "5H"]),
		seven = rankHand(["3H", "4H", "5H", "6H", "7H"]);
	assert.ok(seven[1] > wheel[1], "7-high straight flush outscores the wheel");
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

test("bestRank: tie sets span non-adjacent equals", () => {
	let a = [ "Two pair", [ 64, 32, 1 ]],
		b = [ "Pair", [ 16, 5 ]];
	let r = bestRank([a, b, a, a]);
	assert.equal(r[0], a);
	assert.deepEqual(r[1].slice().sort((x, y) => x - y), [0, 2, 3]);
});

test("bestRank: kickers break equal pairs, component by component", () => {
	let hi = [ "Pair", [ 8, 4096 + 2048 + 128 ]],  // pair of 4s, kickers A,K,9
		lo = [ "Pair", [ 8, 4096 + 1024 + 128 ]];  // pair of 4s, kickers A,Q,9
	let r = bestRank([lo, hi]);
	assert.equal(r[0], hi, "listed second still wins on the better kicker");
	assert.deepEqual(r[1], [1]);
	r = bestRank([ [ "Pair", [ 8, 100 ]], hi ]);
	assert.equal(r[0], hi, "a bigger pair beats any kickers");
});

test("bestRank: full houses break on the pair, quads on the kicker", () => {
	let r = bestRank([ [ "Full house", [ 16, 2048 ]], [ "Full house", [ 16, 4096 ]] ]);
	assert.equal(r[0][0], "Full house");
	assert.deepEqual(r[1], [1], "666AA beats 666KK on the pair");
	r = bestRank([ [ "Four of a kind", [ 8, 2048 ]], [ "Four of a kind", [ 8, 4096 ]] ]);
	assert.deepEqual(r[1], [1], "quads of 4s with an ace kicker beats the king kicker");
});

test("bestRank: equal straights and flushes tie", () => {
	let r = bestRank([ [ "Straight", 248 ], [ "Flush", 9216 ], [ "Straight", 248 ]]);
	assert.equal(r[0][0], "Flush", "the flush takes the board");
	r = bestRank([ [ "Straight", 248 ], [ "Straight", 248 ]]);
	assert.deepEqual(r[1].sort((x, y) => x - y), [0, 1], "identical straights split");
	r = bestRank([ [ "Flush", 9216 ], [ "Flush", 9216 ]]);
	assert.deepEqual(r[1].sort((x, y) => x - y), [0, 1], "identical flushes split — suits never break a tie");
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

test("describeHand: every hand type in words", () => {
	assert.equal(describeHand([ "8H", "8S", "4D", "9C", "QS" ]), "Pair of 8's");
	assert.equal(describeHand([ "8H", "8S", "4D", "4C", "QS" ]), "Two pair, 8's and 4's");
	assert.equal(describeHand([ "8H", "8S", "8D", "4C", "QS" ]), "Three 8's");
	assert.equal(describeHand([ "5H", "6D", "7S", "8C", "9H" ]), "9-high straight");
	assert.equal(describeHand([ "AH", "2D", "3S", "4C", "5H" ]), "5-high straight", "the wheel reads 5-high");
	assert.equal(describeHand([ "2H", "5H", "9H", "JH", "KH" ]), "King-high flush");
	assert.equal(describeHand([ "8H", "8S", "8D", "4C", "4S" ]), "8's full of 4's");
	assert.equal(describeHand([ "8H", "8S", "8D", "8C", "QS" ]), "Four 8's");
	assert.equal(describeHand([ "5H", "6H", "7H", "8H", "9H" ]), "9-high straight flush");
	assert.equal(describeHand([ "5H", "6H", "7H", "8H", "9H", "TD", "JC", "QS" ]), "9-high straight flush",
		"the flush suit's own straight phrases it, not the higher off-suit run");
	assert.equal(describeHand([ "AH", "KD", "9C", "7S", "4H" ]), "Ace high");
	assert.equal(describeHand([ "TH", "TS", "9D", "9C", "QS" ]), "Two pair, 10's and 9's", "tens read as 10");
});

test("describeHand: seven cards phrase the best five, the odd set falls back", () => {
	// hole and board, the way the result line reads them
	assert.equal(describeHand([ "QH", "TH", "AH", "KH", "9H", "5H", "2H" ]), "Ace-high flush");
	assert.equal(describeHand([ "8H", "4S", "8D", "8C", "4H", "KD", "2C" ]), "8's full of 4's");
	assert.equal(describeHand([ "KH", "KS", "8D", "8C", "8H", "2S", "3D" ]), "8's full of K's",
		"two trips read the higher as the trips");
	assert.equal(describeHand([ "AH", "AD", "7H", "7D", "KS", "9C", "2S" ]), "Two pair, A's and 7's");
	assert.equal(describeHand([ "AH", "2C", "3S", "4H", "5D", "KS", "9C" ]), "5-high straight",
		"the wheel straight phrases over the ace-high cards");

	// an empty hand, a fold's sentinel: the bare fallback names, never a crash
	assert.equal(describeHand([]), "Sitting out");
	assert.equal(describeHand([ "Fold", 0 ]), "Sitting out");
	assert.equal(describeHand(null), "Sitting out");
});