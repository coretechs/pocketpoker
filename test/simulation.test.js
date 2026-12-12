const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const poker = require("../poker.js");
const { Table, Player } = poker;

console.log = () => {}; // silence engine logging

const ROUNDS = 300;
const PLAYERS = ["A", "B", "C", "D", "E", "F"];

// strategies: (legal, player, table) -> { action, amount? }
const strategies = {
	allCall: legal => ({ action: legal.call ? "call" : "check" }),
	allFold: legal => ({ action: legal.call ? "fold" : "check" }),
	escalate: legal => ({ action: legal.raise ? "raise" : (legal.call ? "call" : "check"), amount: legal.raise ? legal.raiseTo : undefined }),
	shove: legal => ({ action: legal.raise ? "raise" : (legal.call ? "call" : "check"), amount: legal.raise ? legal.raiseMax : undefined }),
	random: legal => {
		let options = [];
		if(legal.raise) options.push(["raise", legal.raiseTo], ["raise", legal.raiseMax]);
		if(legal.call) options.push(["call"]);
		if(legal.check) options.push(["check"]);
		let pick = options[crypto.randomInt(options.length)];
		return { action: pick[0], amount: pick[1] };
	}
};

function playRound (t, strategy) {
	// top stacks back up so short-stacked players don't get tabled mid-simulation
	t.players.forEach(p => p.chips = 1000);
	let C0 = t.players.reduce((s, p) => s + p.chips, 0) + t.chips,
		wagers = () => t.players.reduce((s, p) => s + p.wager, 0),
		potSum = () => t.pot.reduce((s, e) => s + e[3], 0),
		invariant = () => t.players.reduce((s, p) => s + p.chips, 0) + wagers() + potSum() + t.chips,
		guard = 0;

	t.startHand();

	assert.equal(invariant(), C0, "conserved after blinds");

	while(!t.handOver) {
		assert.ok(guard++ < 500, "hand terminates");
		let b = t.betting;
		assert.ok(b, "betting exists while the hand is live");
		let p = b.playerAt(b.current),
			legal = b.legal(p.id),
			choice = strategy(legal, p, t);
		assert.ok(t.act(p.id, choice.action, choice.amount), "legal action: " + choice.action);
		// the final act triggers the showdown: chips absorb the pot before nextRound clears it
		if(!t.handOver) assert.equal(invariant(), C0, "conserved after every action");
	}

	// fold-outs end the hand before the board runs out; showdowns run all four streets
	assert.ok(t.stage >= 1 && t.stage <= 4, "stage in range");
	assert.ok(t.winner.length, "winner is set");
	assert.notEqual(t.winner[2], "Nobody", "a hand always produces a winner");
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0) + t.chips, C0, "conserved after payouts");

	t.nextRound();
}

function makeTable (names) {
	let t = new Table("sim");
	(names || PLAYERS).forEach((n, i) => t.join(new Player(i, n)));
	return t;
}

test("simulation: all-call rounds conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.allCall);
});

test("simulation: escalating raise rounds drive players all-in and conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.escalate);
});

test("simulation: shoves conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.shove);
});

test("simulation: pre-flop fold-outs conserve chips and pay the survivor", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.allFold);
});

test("simulation: random strategy conserves chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.random);
});

test("simulation: heads-up conserves chips", () => {
	let t = makeTable(["X", "Y"]);
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.random);
});