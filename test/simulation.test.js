const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const { Table, Player } = poker;

console.log = () => {}; // silence engine logging

const ROUNDS = 300;
const PLAYERS = ["A", "B", "C", "D", "E", "F"];

function playRound (t, wagerFn) {
	// top stacks back up so short-stacked players don't get tabled mid-simulation
	t.players.forEach(p => p.chips = 1000);
	let C0 = t.players.reduce((s, p) => s + p.chips, 0) + t.chips;
	let wagers = () => t.players.reduce((s, p) => s + p.wager, 0);
	let potSum = () => t.pot.reduce((s, e) => s + e[3], 0);
	let invariant = () => t.players.reduce((s, p) => s + p.chips, 0) + wagers() + potSum() + t.chips;

	t.blinds();
	assert.equal(invariant(), C0, "conserved after blinds");

	t.deal();
	let done = t.bets(wagerFn);
	assert.equal(invariant(), C0, "conserved after preflop bets");

	if(!done) { t.flop(); done = t.bets(wagerFn); assert.equal(invariant(), C0, "conserved after flop"); }
	if(!done) { t.turn(); done = t.bets(wagerFn); assert.equal(invariant(), C0, "conserved after turn"); }
	if(!done) { t.river(); done = t.bets(wagerFn); assert.equal(invariant(), C0, "conserved after river"); }

	assert.equal(t.stage <= 4, true);
	assert.doesNotThrow(() => t.result(), "result never crashes");
	assert.ok(t.winner.length, "winner is set");
	assert.notEqual(t.winner[2], "Nobody", "a hand always produces a winner");

	t.payouts();
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0) + t.chips, C0, "conserved after payouts");

	t.nextRound();
}

function makeTable () {
	let t = new Table("sim");
	PLAYERS.forEach((n, i) => t.join(new Player(i, n)));
	return t;
}

test("simulation: all-call rounds conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, (p, table) => table.potMin);
});

test("simulation: escalation rounds (constant 3x raises) drive players all-in and conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, (p, table) => table.potMin * 3);
});

test("simulation: pre-flop fold-outs conserve chips and pay the survivor", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, () => 0);
});

test("simulation: random default bot conserves chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t);
});

test("simulation: all-ins conserve chips", () => {
	let t = makeTable();
	for(let r = 0; r < ROUNDS; r++) playRound(t, p => p.chips + p.wager);
});

test("simulation: short table (2 players) conserves chips", () => {
	let t = new Table("hu");
	t.join(new Player(0, "X"));
	t.join(new Player(1, "Y"));
	let wagerFn = (p, table) => table.potMin;
	for(let r = 0; r < ROUNDS; r++) playRound(t, wagerFn);
});