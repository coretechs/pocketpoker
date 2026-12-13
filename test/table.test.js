// test/table.test.js — table flow: blinds, deals, payouts, stands.

const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const { Table, Player } = poker;
const deck = require("../engine/deck.js");

function makeTable (names, chips, options) {
	let t = new Table("test", options);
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
	let d = deck.shuffleDeck(deck.cards);
	assert.equal(d.length, 52);
	assert.equal(new Set(d).size, 52);
});

test("deck: drawHand removes and returns", () => {
	let d = deck.shuffleDeck(deck.cards);
	let drawn = deck.drawHand(d, 5);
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

test("blinds: a lone player posts no blinds", () => {
	let t = makeTable(["Solo"]);
	t.blinds();
	assert.equal(t.players[0].wager, 0);
	assert.equal(t.players[0].chips, 1000);
	assert.deepEqual(t.pot, []);
});

test("blinds: a sitter-out posts none — the live seats post beside the button", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.players[1].away = true;
	t.blinds();
	assert.deepEqual(t.players.map(p => p.wager), [0, 0, 10, 25], "P2 and P3 — the first two live seats left of the button — post");
});

test("blinds: two live seats keep the heads-up shape when the button is live", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.players[2].away = true;
	t.blinds();
	assert.equal(t.players[0].wager, 10, "the button posts the small blind");
	assert.equal(t.players[1].wager, 25, "the other live seat posts the big");
	assert.equal(t.players[2].wager, 0, "the sitter posts none");
});

test("blinds: two live seats with the button sitting out post beside it", () => {
	// the button away: no heads-up shape to keep — the blinds post to the
	// first two live seats left of the button, as the multi-way rule does
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.players[0].away = true;
	t.blinds();
	assert.deepEqual(t.players.map(p => p.wager), [0, 10, 25]);
});

test("blinds: one live seat among sitters-out posts no blinds", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.players[1].away = true;
	t.players[2].away = true;
	t.blinds();
	assert.deepEqual(t.players.map(p => p.wager), [0, 0, 0]);
	assert.equal(t.players[0].chips, 1000);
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

test("blinds: constructor options set the blinds", () => {
	let t = new Table("test", { smallBlind: 25, bigBlind: 50 });
	assert.equal(t.sb, 25);
	assert.equal(t.bb, 50);

	t = makeTable(["P0", "P1", "P2", "P3"], null, { smallBlind: 25, bigBlind: 50 });
	t.button = 0;
	t.blinds();
	assert.deepEqual(t.players.map(p => p.wager), [0, 25, 50, 0]);
	assert.equal(t.players[1].chips, 975);
	assert.equal(t.players[2].chips, 950);
});

test("blinds: no or unusable options fall back to 10/25", () => {
	assert.deepEqual([new Table("a").sb, new Table("a").bb], [10, 25]);
	assert.deepEqual([new Table("b", {}).sb, new Table("b", {}).bb], [10, 25]);
	let t = new Table("c", { smallBlind: 0, bigBlind: -5 });
	assert.equal(t.sb, 10);
	assert.equal(t.bb, 25);
	let u = new Table("d", { smallBlind: "25", bigBlind: null });
	assert.equal(u.sb, 10);
	assert.equal(u.bb, 25);
});

test("levels: parseLevels reads the schedule's pairs", () => {
	assert.deepEqual(poker.parseLevels("10/25, 15/30, 20/40"), [ [10, 25], [15, 30], [20, 40] ]);
	assert.deepEqual(poker.parseLevels(" 10/25 , 15/30 "), [ [10, 25], [15, 30] ]);
	assert.deepEqual(poker.parseLevels([ [10, 25], [15, 30] ]), [ [10, 25], [15, 30] ]);
	assert.deepEqual(poker.parseLevels("10/25"), [ [10, 25] ]);
	assert.equal(poker.parseLevels(""), null);
	assert.equal(poker.parseLevels(null), null);
	assert.equal(poker.parseLevels(42), null);
	assert.equal(poker.parseLevels("10/25, oops"), null, "one bad pair sinks the schedule");
	assert.equal(poker.parseLevels("25/10"), null, "the small blind outranks the big");
	assert.equal(poker.parseLevels("0/25"), null);
	assert.equal(poker.parseLevels("10.5/25"), null, "blinds are whole chips");
	assert.equal(poker.parseLevels([]), null);
});

test("levels: parseEscalation reads the trigger", () => {
	assert.deepEqual(poker.parseEscalation({ unit: "rounds", every: 10 }), { unit: "rounds", every: 10 });
	assert.deepEqual(poker.parseEscalation({ unit: "minutes", every: 1 }), { unit: "minutes", every: 1 });
	assert.equal(poker.parseEscalation({ unit: "rounds", every: 1.5 }), null, "rounds count whole hands");
	assert.equal(poker.parseEscalation({ unit: "hours", every: 1 }), null);
	assert.equal(poker.parseEscalation({ unit: "rounds" }), null);
	assert.equal(poker.parseEscalation({ unit: "rounds", every: 0 }), null);
	assert.equal(poker.parseEscalation(null), null);
	assert.equal(poker.parseEscalation("rounds"), null);
});

test("levels: the schedule's first pair opens the table, setLevel moves it", () => {
	let t = new Table("test", { levels: "10/25, 20/40, 30/60", escalation: { unit: "rounds", every: 2 }, smallBlind: 999, bigBlind: 999 });
	assert.deepEqual(t.levels, [ [10, 25], [20, 40], [30, 60] ]);
	assert.equal(t.sb, 10, "the schedule's first pair opens the table, whatever sb/bb said");
	assert.equal(t.bb, 25);
	assert.equal(t.level, 0);

	assert.equal(t.setLevel(1), 1);
	assert.equal(t.sb, 20);
	assert.equal(t.bb, 40);
	assert.equal(t.setLevel(9), 2, "clamped to the schedule's end");
	assert.equal(t.setLevel(-3), 0);

	// the posted blinds follow the level: heads-up, the button posts the small
	let t2 = makeTable(["P0", "P1"], null, { levels: "10/25, 20/40", escalation: { unit: "rounds", every: 1 } });
	t2.button = 0;
	t2.setLevel(1);
	t2.blinds();
	assert.deepEqual(t2.players.map(p => p.wager), [20, 40], "heads-up: the button posts the level's small blind");

	// static tables and garbage stay as they are
	let s = new Table("test", { smallBlind: 15, bigBlind: 30 });
	assert.equal(s.levels, null);
	assert.equal(s.escalation, null);
	assert.equal(s.setLevel(2), 0, "a static table has nowhere to climb");
	assert.equal(s.sb, 15);
	assert.equal(new Table("g", { levels: "nope" }).levels, null);
	assert.equal(new Table("e", { escalation: { unit: "rounds", every: 2 } }).escalation, null, "a trigger needs a schedule");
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

test("startHand: two live seats among sitters keep the heads-up lead", () => {
	// the button posts the small, P3 the big, and the sitters between them
	// change nothing: the first to act is still the seat left of the big
	// blind — the button, walked past the sitters
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.players[1].away = true;
	t.players[2].away = true;
	t.startHand();
	assert.deepEqual(t.players.map(p => p.hand.length), [2, 0, 0, 2], "the sitters draw no hand");
	assert.deepEqual(t.players.map(p => p.wager), [10, 0, 0, 25], "the button and P3 post, heads-up style");
	assert.equal(t.betting.current, 0, "left of the big blind, the walk lands on the button");
});

test("startHand: three live seats among sitters keep the multi-way lead", () => {
	// the blinds post to the first two live seats left of the button (P1,
	// P3), and the seat after the big blind — P0 — leads as UTG ever did;
	// the old (button+3) nominal would have landed on the sitter
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.players[2].away = true;
	t.startHand();
	assert.deepEqual(t.players.map(p => p.hand.length), [2, 2, 0, 2]);
	assert.deepEqual(t.players.map(p => p.wager), [0, 10, 0, 25]);
	assert.equal(t.betting.current, 0, "left of the big blind: P0 acts first");
});

test("act: custom blinds drive the pot, the min raise, and a full hand", () => {
	let t = makeTable(["P0", "P1", "P2"], null, { smallBlind: 25, bigBlind: 50 });
	t.button = 0;
	t.startHand();
	assert.equal(t.betting.potMin, 50, "the preflop pot starts at the big blind");
	assert.equal(t.betting.minRaise, 50, "the min raise scales with the big blind");

	let guard = 0;
	while(!t.handOver && guard++ < 50) botAct(t, alwaysCall);
	assert.ok(t.handOver);
	assert.equal(t.stage, 4, "the board ran out");
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 3000, "chips conserved");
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
	assert.equal(t.byFold, true, "the uncontested win is flagged");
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
	assert.equal(t.byFold, false, "a hand that reached the river was contested");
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

test("payouts: three-way high-card tie splits one pot", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	// equal commitments of 100 -> pot 300; everyone plays A,K,9,7,4 off the board
	t.players[0].total = 100; t.players[0].chips = 900;
	t.players[1].total = 100; t.players[1].chips = 900;
	t.players[2].total = 100; t.players[2].chips = 900;
	t.pot = [[0, 4, "P0", 100], [0, 4, "P1", 100], [0, 4, "P2", 100]];
	t.players[0].hand = ["AH", "KD"];
	t.players[1].hand = ["AS", "KC"];
	t.players[2].hand = ["AC", "KS"];
	t.cards = ["9H", "7D", "4C", "2S", "3H"];
	t.result();
	t.payouts();
	assert.equal(t.winner[2], "P0, P1, P2");
	assert.deepEqual(t.lastPayouts, [{ amount: 300, winners: [ "P1", "P2", "P0" ], shares: [ 100, 100, 100 ] }], "winners listed from the seat left of the button");
	assert.deepEqual(t.players.map(p => p.chips), [1000, 1000, 1000]);
});

test("payouts: odd chip in a split goes to the first winner left of the button", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	// P0 all-in for 95, P1 and P2 at 100, P2 folds: the main pot is 285
	// (285 = 2 x 142 + 1) and the folded man's 10 rides as a side pot for P1
	t.players[0].total = 95; t.players[0].chips = 905;
	t.players[1].total = 100; t.players[1].chips = 900;
	t.players[2].total = 100; t.players[2].chips = 900;
	t.players[2].folded = true;
	t.pot = [[0, 4, "P0", 95], [0, 4, "P1", 100], [0, 4, "P2", 100]];
	t.players[0].hand = ["AH", "KD"];
	t.players[1].hand = ["AS", "KC"];
	t.players[2].hand = ["AC", "KS"];
	t.cards = ["9H", "7D", "4C", "2S", "3H"];
	t.result();
	t.payouts();
	assert.deepEqual(t.lastPayouts, [
		{ amount: 285, winners: [ "P1", "P0" ], shares: [ 143, 142 ] },
		{ amount: 10, winners: [ "P1" ], shares: [ 10 ] }
	]);
	assert.equal(t.players[0].chips, 905 + 142);
	assert.equal(t.players[1].chips, 900 + 143 + 10, "the odd chip lands with the first winner left of the button");
	assert.equal(t.players[2].chips, 900);
});

test("payouts: a tied side pot is awarded independently of the main pot", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	// P0 all-in for 100 with the best hand; P1 and P2 at 300 tie on the side pot
	t.players[0].total = 100; t.players[0].allIn = true; t.players[0].chips = 900;
	t.players[1].total = 300; t.players[1].chips = 700;
	t.players[2].total = 300; t.players[2].chips = 700;
	t.pot = [[0, 4, "P0", 100], [0, 4, "P1", 300], [0, 4, "P2", 300]];
	t.players[0].hand = ["QH", "TH"]; // flush A,K,Q,T,9 — beats the board
	t.players[1].hand = ["QS", "TS"]; // two spades: plays the board flush A,K,9,5,2
	t.players[2].hand = ["JS", "TC"]; // plays the same board flush
	t.cards = ["AH", "KH", "9H", "5H", "2H"];
	t.result();
	t.payouts();
	assert.equal(t.winner[2], "P0", "the result names the overall best hand");
	assert.deepEqual(t.lastPayouts, [
		{ amount: 300, winners: [ "P0" ], shares: [ 300 ] },
		{ amount: 400, winners: [ "P1", "P2" ], shares: [ 200, 200 ] }
	]);
	assert.deepEqual(t.players.map(p => p.chips), [1200, 900, 900]);
});

test("payouts: equal pairs break on the kickers, not the suits", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 0;
	t.players[0].total = 50; t.players[0].chips = 950;
	t.players[1].total = 50; t.players[1].chips = 950;
	t.pot = [[0, 4, "P0", 50], [0, 4, "P1", 50]];
	t.players[0].hand = ["AC", "KS"]; // pair of 7s with kickers A,K,9
	t.players[1].hand = ["AD", "QH"]; // pair of 7s with kickers A,Q,9
	t.cards = ["7H", "7S", "9C", "2D", "5H"];
	t.result();
	t.payouts();
	assert.equal(t.winner[2], "P0");
	assert.deepEqual(t.lastPayouts, [{ amount: 100, winners: [ "P0" ], shares: [ 100 ] }]);
	assert.equal(t.players[0].chips, 950 + 100);
	assert.equal(t.players[1].chips, 950);
});

test("stand: waiting-room stand just shifts seats and the button", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 3;
	assert.equal(t.stand(1), true);
	assert.equal(t.button, 2, "button still points at P3");
	assert.equal(t.players[t.button].name, "P3");
	assert.equal(t.stand(99), false, "unknown player");
});

test("stand: mid-hand — wagers become dead money, the turn passes on", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0; // SB = P1, BB = P2, UTG = P0
	t.startHand();
	assert.equal(t.betting.current, 0);

	// P1 (SB) stands before acting: the 10 chips stay live in the pot
	assert.equal(t.stand(1), true);
	assert.equal(t.players.length, 2);
	assert.deepEqual(t.pot, [[0, 1, "P1", 10]]);
	assert.equal(t.betting.current, 0, "turn did not move");
	t.evaluateStreet();
	assert.equal(t.handOver, false);

	t.act(0, "fold"); // P0 folds to the BB
	assert.ok(t.handOver, "fold-out completes the hand");
	assert.equal(t.players[1].chips, 975 + 35, "P2 wins the blinds plus the dead money");
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 2010, "3000 buy-in minus P1's 990 cash-out");
	assert.deepEqual(t.lastPayouts, [{ amount: 35, winners: [ "P2" ], shares: [ 35 ] }]);
});

test("stand: mid-hand — the actor standing hands the turn to the next seat", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.startHand();
	assert.equal(t.betting.current, 0, "P0 on lead");

	t.stand(0);
	assert.equal(t.betting.playerAt(t.betting.current).name, "P1", "P1 takes over the lead");
	t.evaluateStreet();
	assert.equal(t.handOver, false, "street continues with the repaired indices");
});

test("stand: mid-hand — the player to act standing ends the hand", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 0; // heads-up: P0 = SB on lead
	t.startHand();
	t.act(0, "raise", 200); // P0 raises; P1 to act
	assert.equal(t.betting.current, 1);

	t.stand(1); // P1 walks away: the 25 BB stays as dead money
	t.evaluateStreet();
	assert.ok(t.handOver, "hand ends with the stand");
	assert.equal(t.players.length, 1);
	assert.deepEqual(t.lastPayouts, [{ amount: 225, winners: [ "P0" ], shares: [ 225 ] }]);
	assert.equal(t.players[0].chips, 800 + 225, "P0 wins its own raise plus the dead money");
	assert.equal(t.players[0].chips + 975, 2000, "P1 cashes out 975; chips conserved");
});

test("act: the postflop lead skips a seat that folded preflop", () => {
	let t = makeTable(["P0", "P1", "P2", "P3", "P4", "P5"]);
	t.button = 0;
	t.startHand();

	// preflop order P3→P4→P5→P0→P1→P2: a raise, folds to the SB, the SB folds
	assert.ok(t.act(3, "raise", 50));
	assert.ok(t.act(4, "fold"));
	assert.ok(t.act(5, "call"));
	assert.ok(t.act(0, "fold"));
	assert.ok(t.act(1, "fold"));
	assert.ok(t.act(2, "call"));

	assert.equal(t.stage, 2, "the flop is reached");
	assert.equal(t.betting.current, 2, "the folded SB's lead seat passes to the next player who can act");
	assert.ok(t.act(2, "check"), "the flop is playable");
	assert.equal(t.betting.current, 3, "the flop runs on");
});

test("act: the postflop lead skips an all-in seat too", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.players[2].chips = 5000; // the BB can call the shove and stay live
	t.button = 0;
	t.startHand();

	// preflop order P3→P0→P1→P2: the SB shoves, the BB calls
	assert.ok(t.act(3, "fold"));
	assert.ok(t.act(0, "fold"));
	assert.ok(t.act(1, "raise", 1000)); // SB all-in
	assert.ok(t.act(2, "call"));        // closes preflop

	assert.equal(t.stage, 2);
	assert.equal(t.betting.current, 2, "the all-in SB's seat is skipped postflop");
	assert.ok(t.act(2, "check"));
	assert.equal(t.stage, 3, "P2 plays the turn alone");
	assert.ok(t.act(2, "check"));
	assert.equal(t.stage, 4);
	assert.ok(t.act(2, "check"));
	assert.ok(t.handOver, "the river completes to a showdown");
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 8000, "chips conserved");
});

test("sit out: a mid-hand joiner takes no part until the next hand", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.button = 0;
	t.startHand();
	t.join(new Player(3, "P3"));

	t.act(0, "call");
	t.act(1, "call");
	t.act(2, "check"); // preflop completes without the joiner

	assert.equal(t.stage, 2, "board came");
	assert.equal(t.players[3].hand.length, 0, "joiner still holds no cards");
	assert.equal(t.betting.playerAt(t.betting.current).name, "P1", "postflop starts left of the button");
});

test("sit out: the table rolls on without the sitter — chips conserved", () => {
	let t = makeTable(["P0", "P1", "P2", "P3"]);
	t.button = 0;
	t.players[2].away = true;
	let stack = t.players[2].chips;
	t.startHand();

	let guard = 0;
	while(!t.handOver && guard++ < 50) botAct(t, alwaysCall);
	assert.ok(t.handOver);
	assert.equal(t.stage, 4, "the board ran out");
	assert.equal(t.players[2].hand.length, 0, "the sitter never drew a hand");
	assert.equal(t.players[2].chips, stack, "the sitter never committed");
	assert.equal(t.players[2].total, 0);
	assert.equal(t.players.reduce((s, p) => s + p.chips, 0), 4000, "chips conserved");
});