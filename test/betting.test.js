// test/betting.test.js — the betting engine: turn order, min-raises, reopens.

const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const { Betting } = require("../engine/betting.js");

function makeTable (names) {
	let t = new poker.Table("betting");
	names.forEach((n, i) => t.join(new poker.Player(i, n)));
	// betting rounds only exist after the deal: give everyone a hand so the
	// sitting-out filter (empty hand = not in the hand) keeps them eligible
	t.players.forEach(p => p.hand = [ "2C", "3D" ]);
	return t;
}

// start a hand, then jump straight to a fresh betting round with given params
function betting (t, startIdx, potMin) {
	return new Betting(t, startIdx, potMin);
}

test("turn order: preflop starts left of the big blind", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0; // SB=1, BB=2, UTG=3
	let b = betting(t, (t.button + 3) % 4, t.bb);
	assert.equal(b.current, 3);
});

test("turn order: postflop starts left of the button", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	let b = betting(t, (t.button + 1) % 4, 0);
	assert.equal(b.current, 1, "small blind acts first postflop");
});

test("legal: matched player checks, behind player calls", () => {
	let t = makeTable(["P0", "P1"]);
	let b = betting(t, 0, 25);
	t.players[0].wager = 25;
	let l0 = b.legal(t.players[0].id);
	assert.equal(l0.check, true);
	assert.equal(l0.call, false);

	let l1 = b.legal(t.players[1].id); // wager 0
	assert.equal(l1.check, false);
	assert.equal(l1.call, true);
	assert.equal(l1.callAmount, 25);
});

test("legal: raise range and all-in bounds", () => {
	let t = makeTable(["P0", "P1"]);
	let b = betting(t, 0, 25);
	t.players[0].wager = 25;
	t.players[0].chips = 100;
	let l = b.legal(t.players[0].id);
	assert.equal(l.raise, true);
	assert.equal(l.raiseTo, 50, "minimum raise is potMin + minRaise(bb)");
	assert.equal(l.raiseMax, 125);

	// short stack: only an all-in raise is possible
	t.players[0].chips = 10;
	l = b.legal(t.players[0].id);
	assert.equal(l.raise, true, "maxTotal > potMin");
	assert.equal(l.raiseTo, 35, "capped at chips + wager");
	assert.equal(l.raiseMax, 35);
});

test("act: out of turn, bad check, bad raise all rejected", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	let b = betting(t, 0, 25);
	assert.equal(b.act(1, "call"), false, "P1 is not the actor");
	assert.equal(b.act(0, "check"), false, "P0 faces a call of 25");
	assert.equal(b.act(0, "raise", 30), false, "short of the min raise and not all-in");
	assert.equal(b.act(0, "raise", 5000), false, "more than the stack allows");
	assert.equal(b.act(0, "raise", 50), true, "minimum raise accepted");
	assert.equal(b.potMin, 50);
	assert.equal(b.minRaise, 25, "min raise grows to the last increment (50 - 25)");
	assert.equal(b.current, 1, "turn moved on");
});

test("act: call is capped by the stack and goes all-in", () => {
	let t = makeTable(["P0", "P1"]);
	let b = betting(t, 0, 100);
	t.players[0].wager = 0;
	t.players[0].chips = 40;
	assert.equal(b.act(0, "call"), true);
	assert.equal(t.players[0].wager, 40);
	assert.equal(t.players[0].chips, 0);
	assert.equal(t.players[0].allIn, true);
	assert.equal(b.potMin, 100, "short all-in call does not raise potMin");
});

test("done: big blind keeps its preflop option", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0; // SB=1, BB=2, UTG=0
	let b = betting(t, 0, 25);
	t.players[0].wager = 25;
	t.players[1].wager = 25;
	t.players[2].wager = 25;
	b.hasActed[0] = true;
	b.hasActed[1] = true;
	assert.equal(b.done(), false, "BB matched but has not acted");
	b.current = 2;
	b.act(2, "check");
	assert.equal(b.done(), true);
});

test("done: a lone active player who is unmatched keeps the street alive", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	let b = betting(t, 0, 100);
	// P0 and P1 all-in for 100; P2 active but only matched 60
	t.players[0].wager = 100; t.players[0].chips = 0; t.players[0].allIn = true;
	t.players[1].wager = 100; t.players[1].chips = 0; t.players[1].allIn = true;
	t.players[2].wager = 60;
	b.hasActed = [true, true, false];
	assert.equal(b.activeIdxs().length, 1);
	assert.equal(b.done(), false, "P2 still faces a 40 call");
	b.current = 2;
	assert.equal(b.act(2, "call"), true);
	assert.equal(t.players[2].wager, 100);
	assert.equal(b.done(), true);
});

test("reopen: a full raise resets the others, a short all-in raise does not", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	let b = betting(t, 0, 25);
	b.minRaise = 25;

	// P0 full raise to 50: everyone else's hasActed resets
	b.hasActed = [true, true, true];
	b.act(0, "raise", 50);
	assert.deepEqual(b.hasActed, [true, false, false]);

	// P1 short all-in to 70 (increment 20 < minRaise 25): no reopen
	b.hasActed = [true, false, true];
	t.players[1].chips = 70; t.players[1].wager = 0;
	assert.equal(b.act(1, "raise", 70), true, "short all-in raise allowed");
	assert.equal(b.potMin, 70);
	assert.equal(b.minRaise, 25, "min raise unchanged by a short all-in");
	assert.equal(b.hasActed[2], true, "P2 not reopened");
});

test("advance: folded and all-in players are skipped", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	let b = betting(t, 0, 0);
	t.players[1].folded = true;
	t.players[2].allIn = true;
	t.players[2].chips = 0;
	b.act(0, "check");
	assert.equal(b.current, 0, "turn wraps to the only active player");
});

test("canAct: only the current actor, never folded/all-in", () => {
	let t = makeTable(["P0", "P1"]);
	let b = betting(t, 0, 0);
	assert.equal(b.canAct(0), true);
	assert.equal(b.canAct(1), false);
	t.players[0].folded = true;
	assert.equal(b.canAct(0), false);
});