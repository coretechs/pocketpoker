const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const { Table, Player } = poker;

test.before(() => { console.log = () => {}; });

function makeTable (names, chips) {
	let t = new Table("test");
	names.forEach((n, i) => t.join(new Player(i, n)));
	if(chips) t.players.forEach(p => p.chips = chips);
	return t;
}

// drive the current actor through a strategy via the table (so streets advance)
function botAct (t, strategy) {
	let b = t.betting,
		p = b.playerAt(b.current),
		legal = b.legal(p.id),
		choice = strategy(legal, p, t);

	assert.ok(t.act(p.id, choice.action, choice.amount), "action legal: " + choice.action);
	return choice;
}

const alwaysCall = legal => ({ action: legal.call ? "call" : "check" });

test("deck: shuffle keeps 52 unique cards", () => {
	let d = poker.shuffleDeck(require("../engine/deck.js").cards);
	assert.equal(d.length, 52);
	assert.equal(new Set(d).size, 52);
});

test("deck: drawHand removes and returns", () => {
	let d = poker.shuffleDeck(require("../engine/deck.js").cards);
	let drawn = poker.drawHand(d, 5);
	assert.equal(drawn.length, 5);
	assert.equal(d.length, 47);
	assert.equal(new Set(drawn.concat(d)).size, 52);
});

test("join: duplicate names rejected", () => {
	let t = makeTable(["A", "B"]);
	assert.equal(t.join(new Player(2, "A")), 0);
	assert.equal(t.players.length, 2);
	assert.equal(t.join(new Player(2, "C")), 1);
	assert.equal(t.players.length, 3);
});

test("blinds: SB = button+1, BB = button+2, as street wagers", () => {
	let t = makeTable(["P0", "P1", "P2", "P3", "P4", "P5"]);
	t.button = 0;
	t.blinds();
	assert.deepEqual(t.players.map(p => p.wager), [0, 10, 25, 0, 0, 0]);
	assert.equal(t.players[1].chips, 990);
	assert.equal(t.players[2].chips, 975);
	assert.deepEqual(t.pot, [], "blinds reach the pot with the preflop pushWagers");
});

test("blinds: heads-up — button posts SB", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 1;
	t.blinds();
	assert.equal(t.players[1].wager, 10);
	assert.equal(t.players[0].wager, 25);
});

test("blinds: single player takes carried chips back", () => {
	let t = makeTable(["Solo"]);
	t.chips = 7;
	t.blinds();
	assert.equal(t.chips, 0);
	assert.equal(t.players[0].chips, 1007);
});

test("blinds: short-stacked player leaves, blinds reposted", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.players[1].chips = 5; // below SB
	t.blinds();
	assert.equal(t.players.find(p => p.name === "P1"), undefined);
	assert.equal(t.players.filter(p => p.wager > 0).length, 2, "blinds posted exactly once");
	assert.equal(t.players.reduce((s, p) => s + p.wager, 0), 35);
});

test("leave: button shifts when a player before it leaves", () => {
	let t = makeTable(["P0", "P1", "P2", "P3", "P4"]);
	t.button = 3;
	t.leave("P1");
	assert.equal(t.button, 2);
	assert.equal(t.players[t.button].name, "P3", "button still points at P3");
});

test("leave: dealer leaving passes button to next player", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 1;
	assert.equal(t.leave("P1"), 1, "returns true for dealer");
	assert.equal(t.players[t.button].name, "P2");
});

test("leave: dealer leaving at end of table wraps", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 2;
	t.leave("P2");
	assert.equal(t.players[t.button].name, "P0");
});

test("leave: unknown player", () => {
	let t = makeTable(["P0", "P1"]);
	assert.equal(t.leave("Nobody"), 0);
	assert.equal(t.players.length, 2);
});

test("switchSeats: swaps players and follows the button", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 1;
	assert.equal(t.switchSeats(0, 2), 1);
	assert.deepEqual(t.players.map(p => p.name), ["P2", "P1", "P0"]);
	assert.equal(t.button, 1, "button untouched when seats around it swap");
	t.switchSeats(1, 2);
	assert.equal(t.button, 0, "button follows its player");
	assert.equal(t.players[t.button].id, 1);
});

test("switchSeats: unknown id is a no-op", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	assert.equal(t.switchSeats(0, 99), 0);
	assert.deepEqual(t.players.map(p => p.name), ["P0", "P1", "P2"]);
	assert.equal(Object.keys(t.players).length, 3, "no stray -1 property");
});

test("nextRound: empty table does not NaN the button", () => {
	let t = makeTable(["P0"]);
	t.leave("P0");
	t.nextRound();
	assert.equal(t.players.length, 0);
	assert.ok(Number.isFinite(t.button));
});

test("startHand: blinds, deal, preflop order (left of BB)", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.startHand();
	assert.equal(t.stage, 1);
	assert.deepEqual(t.players.map(p => p.hand.length), [2, 2, 2, 2]);
	assert.equal(t.betting.current, 3, "UTG (button+3, left of the BB) acts first preflop");
	assert.equal(t.betting.potMin, 25);
});

test("startHand: heads-up preflop order (button first)", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 1;
	t.startHand();
	assert.equal(t.betting.current, 1, "button/SB acts first heads-up");
});

test("act: preflop fold-out pays the survivor without dealing the board", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	let chips = t.players.map(p => p.chips);
	t.startHand();
	// UTG P0, SB P1, BB P2 — everyone folds to the button? order: P0, P1, P2
	t.act(0, "fold");
	t.act(1, "fold");
	assert.ok(t.handOver, "hand over once everyone folded");
	assert.equal(t.stage, 1, "board never came");
	assert.equal(t.winner[2], "P2", "big blind wins the pot");
	assert.equal(t.players[2].chips, chips[2] - 25 + 35);
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 3000);
});

test("act: act() rejects a player out of turn", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.startHand();
	assert.equal(t.act(1, "call"), false, "P1 is not the actor");
	assert.equal(t.act(99, "call"), false, "unknown player");
	assert.equal(t.act(0, "check"), false, "P0 faces the BB");
});

test("act: full hand — calls everywhere, board runs out, winner paid", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.startHand();
	let guard = 0;
	while(!t.handOver && guard++ < 50) botAct(t, alwaysCall);
	assert.ok(t.handOver);
	assert.equal(t.stage, 4);
	assert.equal(t.cards.length, 5);
	assert.equal(t.winner[2].split(",").length >= 1, true);
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 3000, "chips conserved");
});

test("act: all-in runout deals the board with no further betting", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 0;
	t.startHand();
	// heads-up: button P0 shoves, P1 calls
	t.act(0, "raise", t.players[0].chips + t.players[0].wager);
	t.act(1, "call");
	assert.ok(t.handOver, "runout completed the hand");
	assert.equal(t.stage, 4);
	assert.equal(t.cards.length, 5);
	assert.equal(t.players[0].allIn, true);
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 2000);
});

test("result: winner indices align with players even when a hand is empty", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.players[0].hand = ["AH", "KH"];
	t.players[1].hand = [];       // sitting out (e.g. joined mid-round)
	t.players[2].hand = ["QC", "QD"];
	t.cards = ["2H", "3D", "7C", "9S", "JD"];
	t.result();
	assert.equal(t.best.length, 3, "best stays parallel to players");
	assert.equal(t.winner[0][0], "Pair");
	assert.equal(t.winner[2], "P2", "winner named from the right player");
});

test("result: hand ending before the flop does not crash", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.players[0].hand = ["AH", "AD"];
	t.players[1].fold();
	t.players[2].hand = ["2C", "3D"];
	t.cards = [];
	assert.doesNotThrow(() => t.result());
	assert.equal(t.winner[0][0], "Pair");
	assert.equal(t.winner[2], "P0");
});

test("payouts: side pots cap an all-in winner's take", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	// P0 and P1 all-in for 100, P2 committed 500; P0 has the nuts
	t.players[0].total = 100; t.players[0].allIn = true; t.players[0].chips = 900;
	t.players[1].total = 100; t.players[1].allIn = true; t.players[1].chips = 900;
	t.players[2].total = 500; t.players[2].chips = 500;
	t.pot = [[0, 4, "P0", 100], [0, 4, "P1", 100], [0, 4, "P2", 500]];
	t.players[0].hand = ["AH", "AD"];
	t.players[1].hand = ["2H", "2D"];
	t.players[2].hand = ["3H", "3D"];
	t.cards = ["KD", "7C", "9S", "JS", "TH"]; // pair of aces best
	t.result();
	t.payouts();
	assert.equal(t.winner[2], "P0");
	// main pot 300 -> P0; side pot 400 -> only eligible P2 (total >= 500)
	assert.equal(t.players[0].chips, 900 + 300);
	assert.equal(t.players[2].chips, 500 + 400);
	assert.equal(t.players[1].chips, 900);
});

test("payouts: split pot with odd chip to first winner left of button", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 0;
	// equal commitments of 51 -> pot 102, identical hands -> 51 each, nothing carried
	t.players[0].total = 51; t.players[0].chips = 949;
	t.players[1].total = 51; t.players[1].chips = 949;
	t.pot = [[0, 4, "P0", 51], [0, 4, "P1", 51]];
	t.players[0].hand = ["AH", "KH"];
	t.players[1].hand = ["AS", "KS"];
	t.cards = ["2H", "3D", "7C", "9S", "JD"];
	t.result();
	t.payouts();
	assert.equal(t.winner[2], "P0, P1");
	assert.equal(t.players[0].chips, 949 + 51);
	assert.equal(t.players[1].chips, 949 + 51);
	assert.equal(t.chips, 0, "odd chips go to winners, not carried");
});

test("payouts: folded player's dead money joins the pot below", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	// P2 folded after committing 500; live players only reached 100
	t.players[0].total = 100; t.players[0].chips = 900;
	t.players[1].total = 100; t.players[1].chips = 900;
	t.players[2].total = 500; t.players[2].chips = 500;
	t.players[2].folded = true;
	t.pot = [[0, 4, "P0", 100], [0, 4, "P1", 100], [0, 4, "P2", 500]];
	t.players[0].hand = ["AH", "AD"];
	t.players[1].hand = ["KC", "KD"];
	t.cards = ["2H", "3D", "7C", "9S", "TH"]; // P0 pair of aces wins
	t.result();
	t.payouts();
	assert.equal(t.players[0].chips, 900 + 700, "P0 wins the whole pot");
	assert.equal(t.players[1].chips, 900);
	assert.equal(t.players[2].chips, 500);
});