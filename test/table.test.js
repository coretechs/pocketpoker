const test = require("node:test");
const assert = require("node:assert/strict");
const poker = require("../poker.js");
const { Table, Player } = poker;

// silence engine logging during tests
test.before(() => { console.log = () => {}; });
test.after(() => { /* console restored at process exit */ });

function makeTable (names, chips) {
	let t = new Table("test");
	names.forEach((n, i) => t.join(new Player(i, n)));
	if(chips) t.players.forEach(p => p.chips = chips);
	return t;
}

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

test("blinds: posted by button+1 (SB) and button+2 (BB)", () => {
	let t = makeTable(["P0", "P1", "P2", "P3", "P4", "P5"]);
	t.button = 0;
	t.blinds();
	assert.deepEqual(t.pot.map(e => [e[2], e[3]]), [["P1", 10], ["P2", 25]]);
	assert.equal(t.players[1].wager, 0, "wagers moved into the pot");
	assert.equal(t.players[1].chips, 990);
	assert.equal(t.players[2].chips, 975);
});

test("blinds: heads-up — button posts SB", () => {
	let t = makeTable(["P0", "P1"]);
	t.button = 0;
	t.blinds();
	assert.deepEqual(t.pot.map(e => [e[2], e[3]]), [["P0", 10], ["P1", 25]]);
	t.button = 1;
	t = makeTable(["P0", "P1"]);
	t.button = 1;
	t.blinds();
	assert.deepEqual(t.pot.map(e => [e[2], e[3]]), [["P1", 10], ["P0", 25]]);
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
	assert.equal(t.pot.length, 2, "blinds posted exactly once for the new lineup");
	assert.equal(t.pot[0][3] + t.pot[1][3], 35);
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
	assert.equal(t.button, 0);
	assert.ok(Number.isFinite(t.button));
});

test("validActions: booleans, check when matched, call when behind", () => {
	let t = makeTable(["P0"]);
	let p = t.players[0];
	t.potMin = 25;

	p.wager = 25;
	let a = t.validActions(p);
	assert.equal(a.check, true);
	assert.equal(a.call, false);
	assert.equal(a.raise, true); // 1000 chips left can raise

	p.wager = 10;
	a = t.validActions(p);
	assert.equal(a.check, false);
	assert.equal(a.call, true);

	p.chips = 0; p.wager = 10;
	a = t.validActions(p);
	assert.equal(a.call, false, "no chips to call with");
	assert.equal(a.check, false);
	assert.equal(a.fold, true);

	p.chips = 5; p.wager = 20; // total exactly potMin: call all-in, nothing to raise above
	a = t.validActions(p);
	assert.equal(a.call, true);
	assert.equal(a.raise, false, "only all-in possible, nothing above potMin");
	assert.ok(Object.values(a).every(v => typeof v === "boolean"), "all values are booleans");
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
	t.cards = []; // everyone else folded pre-flop
	assert.doesNotThrow(() => t.result());
	assert.equal(t.winner[0][0], "Pair");
	assert.equal(t.winner[2], "P0");
});

test("result: everyone folded is Nobody and pays nothing", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.players.forEach(p => { p.fold(); p.setWager(100); });
	t.pushWagers();
	let sum = () => t.players.reduce((s, p) => s + p.chips, 0) + t.chips + t.pot.reduce((s, e) => s + e[3], 0);
	assert.equal(sum(), 3000);
	t.result();
	assert.equal(t.winner[2], "Nobody");
	t.payouts();
	assert.equal(sum(), 3000, "pot untouched when nobody can win it");
});

test("payouts: pays even when the hand ended before the river", () => {
	let t = makeTable(["P0", "P1", "P2"]);
	t.players[0].hand = ["AH", "KH"];
	t.players[1].hand = ["2C", "3D"];
	t.players[2].fold();
	t.pot = [[0, 0, "P1", 100]]; // pot collected on the flop
	let before = t.players[0].chips;
	t.result();
	t.payouts();
	assert.equal(t.stage, 0, "stage never reached 4");
	assert.equal(t.winner[2], "P0");
	assert.equal(t.players[0].chips, before + 100);
});

test("result: split pot between identical hands", () => {
	let t = makeTable(["P0", "P1"]);
	t.players[0].hand = ["AH", "KH"];
	t.players[1].hand = ["AS", "KS"];
	t.cards = ["2H", "3D", "7C", "9S", "JD"];
	t.pot = [[0, 4, "P0", 50], [0, 4, "P1", 51]];
	t.result();
	assert.equal(t.winner[2], "P0, P1");
	let before = t.players.map(p => p.chips);
	t.payouts();
	assert.equal(t.players[0].chips, before[0] + 50); // floor(101/2)
	assert.equal(t.players[1].chips, before[1] + 50);
	assert.equal(t.chips, 1, "odd chip carried to next pot");
});