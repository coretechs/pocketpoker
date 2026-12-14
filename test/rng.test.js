// test/rng.test.js — seeded RNG determinism and deck shuffle behaviour.

const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const deck = require("../engine/deck.js");
const rng = require("../engine/rng.js");
const { Table, Player } = poker;

// drive one full hand with an always-call/check strategy, then record what happened
function driveHand (t) {
	t.startHand();

	let guard = 0;
	while(!t.handOver && guard++ < 200) {
		let b = t.betting,
			p = b.playerAt(b.current),
			legal = b.legal(p.id),
			choice = { action: legal.call ? "call" : "check" };
		assert.ok(t.act(p.id, choice.action, choice.amount), "action legal: " + choice.action);
	}
	assert.ok(t.handOver, "hand completed");

	return {
		hands: t.players.map(p => p.hand),
		cards: t.cards.slice(),
		payouts: t.lastPayouts.slice()
	};
}

// run several consecutive hands on a table, recording each one's outcome
function handSequences (seed, hands) {
	let t = new Table("test", { seed: seed });
	["A", "B", "C"].forEach((n, i) => t.join(new Player(i, n)));

	let seq = [];
	for(let i = 0; i < hands; i++) {
		seq.push(driveHand(t));
		t.nextRound();
	}
	return seq;
}

test("rng: createRng without seed returns the crypto default", () => {
	assert.equal(rng.createRng(undefined), rng.cryptoRng);
	assert.equal(rng.createRng(null), rng.cryptoRng);
});

test("rng: seeded nextInt is deterministic and within range", () => {
	let a = rng.createRng(42),
		b = rng.createRng(42);

	for(let i = 0; i < 100; i++) {
		let v = a.nextInt(52);
		assert.ok(v >= 0 && v < 52, "nextInt in [0, 52)");
		assert.equal(v, b.nextInt(52), "same seed, same sequence");
	}
});

test("rng: different seeds produce different sequences", () => {
	let a = rng.createRng(1),
		b = rng.createRng(2),
		seqA = [],
		seqB = [];
	for(let i = 0; i < 10; i++) {
		seqA.push(a.nextInt(1e6));
		seqB.push(b.nextInt(1e6));
	}
	assert.notDeepEqual(seqA, seqB);
});

test("rng: cryptoRng carries no state — there is nothing to restore", () => {
	assert.equal(rng.cryptoRng.state(), null);
	assert.equal(rng.createRng(undefined).state(), null);
	assert.equal(rng.createRng(null).state(), null);
});

test("rng: state() round-trips — a restored source resumes the stream exactly", () => {
	let a = rng.createRng(42);
	let seen = [];
	for(let i = 0; i < 10; i++) {
		seen.push([ a.state(), a.float() ]);
	}

	// a fresh source restored to each recorded state reproduces the rest of
	// the stream from that point on
	for(let i = 0; i < seen.length; i++) {
		let [ state, first ] = seen[i],
			b = rng.createRng(42, state);
		assert.equal(b.float(), first, "the restored source's first draw is the recorded one at " + i);
		for(let j = i + 1; j < seen.length; j++) {
			assert.equal(b.float(), seen[j][1], "and every draw after it, at " + j);
		}
	}

	// the state itself walks forward with the draws
	let c = rng.createRng(42),
		prev = c.state();
	c.float();
	assert.notEqual(c.state(), prev, "drawing moves the state");
});

test("rng: createRng(seed, state) equals the stream advanced to that state", () => {
	// advance a natural source, snapshot its state, and start a restored
	// source there: the two streams agree draw for draw
	let natural = rng.createRng(7),
		steps = [];
	for(let i = 0; i < 20; i++) {
		natural.float();
		steps.push(natural.state());
	}

	for(let [ i, state ] of steps.entries()) {
		let restored = rng.createRng(7, state),
			continued = rng.createRng(7);
		for(let j = 0; j <= i; j++) continued.float();   // advance to the same state
		assert.equal(restored.state(), continued.state(), "the restored state matches the advanced one at " + i);
		for(let j = 0; j < 5; j++) {
			assert.equal(restored.float(), continued.float(), "and the streams agree from there, at " + i);
		}
	}

	// undefined leaves the natural seed start; a junk state is coerced the
	// way the seed's is — NaN becomes 0, "abc" with it
	assert.equal(rng.createRng(7, undefined).float(), rng.createRng(7).float());
	assert.equal(rng.createRng(7, NaN).float(), rng.createRng(7, 0).float());
	assert.equal(rng.createRng(7, "abc").float(), rng.createRng(7, 0).float());
});

test("rng: a restored state is coerced like the seed", () => {
	assert.equal(rng.createRng(9, -1).float(), rng.createRng(9, 0xFFFFFFFF).float());
	assert.equal(rng.createRng(9, "12").float(), rng.createRng(9, 12).float());
});

test("rng: seeds are coerced to uint32 (strings, floats, negatives)", () => {
	assert.equal(rng.createRng("7").float(), rng.createRng(7).float());
	assert.equal(rng.createRng(-1).float(), rng.createRng(0xFFFFFFFF).float());
	assert.equal(rng.createRng("abc").float(), rng.createRng(0).float(), "NaN seed becomes 0");
});

test("deck: shuffleDeck with a seeded rng is deterministic", () => {
	let d1 = deck.shuffleDeck(deck.cards, rng.createRng(123)),
		d2 = deck.shuffleDeck(deck.cards, rng.createRng(123)),
		d3 = deck.shuffleDeck(deck.cards, rng.createRng(124));

	assert.deepEqual(d1, d2, "same seed: identical order");
	assert.notDeepEqual(d1, d3, "different seed: different order");
	assert.equal(d1.length, 52);
	assert.equal(new Set(d1).size, 52, "still a valid deck");
});

test("deck: shuffleDeck without rng keeps production behaviour", () => {
	let d1 = deck.shuffleDeck(deck.cards),
		d2 = deck.shuffleDeck(deck.cards);

	assert.equal(d1.length, 52);
	assert.equal(new Set(d1).size, 52);
	assert.notDeepEqual(d1, d2, "crypto default shuffles differ");
});

test("table: same seed produces identical hand sequences", () => {
	assert.deepEqual(handSequences(1234, 5), handSequences(1234, 5));
});

test("table: different seeds produce different hand sequences", () => {
	assert.notDeepEqual(handSequences(1234, 5), handSequences(5678, 5));
});

test("table: unseeded table still deals and plays (production)", () => {
	let seq = handSequences(undefined, 3);
	assert.equal(seq.length, 3);
	seq.forEach(r => {
		assert.equal(r.hands.length, 3, "all players were dealt");
		r.hands.forEach(h => assert.equal(h.length, 2, "two hole cards each"));
		assert.ok(r.cards.length >= 3 && r.cards.length <= 5, "board ran to showdown");
	});

	// two unseeded runs should (almost certainly) differ
	assert.notDeepEqual(handSequences(undefined, 3), handSequences(undefined, 3));
});