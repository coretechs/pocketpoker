// test/simulation.test.js — 300-round property sims: chip conservation, valid pots.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const poker = require("../poker.js");
const { Table, Player } = poker;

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
	let C0 = t.players.reduce((s, p) => s + p.chips, 0),
		wagers = () => t.players.reduce((s, p) => s + p.wager, 0),
		potSum = () => t.pot.reduce((s, e) => s + e[3], 0),
		invariant = () => t.players.reduce((s, p) => s + p.chips, 0) + wagers() + potSum(),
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
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), C0, "conserved after payouts");

	// every pot pays out in full, and only to live contributors
	let potTotal = t.pot.reduce((s, e) => s + e[3], 0),
		paid = t.lastPayouts.reduce((s, p) => s + p.amount, 0);
	assert.equal(paid, potTotal, "every chip in the pot was paid");
	for(let pot of t.lastPayouts) {
		assert.ok(pot.amount > 0 && pot.winners.length >= 1, "a pot has a winner");
		for(let name of pot.winners) {
			let winner = t.players.find(p => p.name === name);
			assert.ok(winner && !winner.folded, "winner " + name + " did not fold");
			assert.ok(winner.total > 0, "winner " + name + " contributed to the pot");
		}
	}

	t.nextRound();
}

function makeTable (names, options) {
	let t = new Table("sim", options);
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

test("simulation: custom blinds (50/100) conserve chips", () => {
	let t = makeTable(null, { smallBlind: 50, bigBlind: 100 });
	for(let r = 0; r < ROUNDS; r++) playRound(t, strategies.random);
});

test("simulation: strategies mixed per player within rounds", () => {
	let t = makeTable();
	let names = Object.keys(strategies),
		mixed = legal => strategies[names[crypto.randomInt(names.length)]](legal);
	for(let r = 0; r < ROUNDS; r++) playRound(t, mixed);
});