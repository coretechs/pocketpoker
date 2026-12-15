// test/lobby.test.js — the lobby registry and per-room table configuration.
//
// Rooms only need io to emit logs and snapshots; a stub keeps them off the
// wire so the blinds plumbing can be checked without sockets. The session
// registry is the real one: sync() walks its sessions to find spectators.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Lobby, DEFAULTS } = require("../server/lobby.js");
const { Sessions } = require("../server/connection.js");
const { BankStore, GRANT } = require("../server/bank.js");

function fakeIo () {
	return { to: () => ({ emit: () => {} }), emit: () => {} };
}

function fakeLobby (options) {
	return new Lobby({ io: fakeIo(), sessions: new Sessions(), options: Object.assign({}, DEFAULTS, options) });
}

// joinPlayer plus a bound session: the start gate counts connected seats,
// so a room test that deals must seat through here — an unbound player
// reads as disconnected and holds the start
function seat (lobby, room, id, name) {
	let p = room.joinPlayer(id, name);
	lobby.deps.sessions.bind(id, name, "sock-" + id, room.name);
	return p;
}

test("lobby: the default tables seed the lobby from tables.json", () => {
	let lobby = fakeLobby();
	assert.equal(lobby.homeName, "House Table", "the file's home flag picks the home table");
	assert.deepEqual(lobby.list().map(t => t.name), [ "House Table", "5-Minute Blind Rise", "10-Round Blind Rise" ]);

	// the home table carries no config of its own: the lobby's defaults
	// shape its blinds, and it holds no schedule
	let home = lobby.get(lobby.homeName);
	assert.equal(home.table.sb, 10);
	assert.equal(home.table.bb, 25);
	assert.equal(home.escalationView(), null);

	// the risers: the eight-pair schedule, one per trigger — each opening
	// at the schedule's first pair whatever the lobby's blinds
	let schedule = [ [10, 25], [15, 30], [20, 40], [30, 60], [40, 80], [50, 100], [75, 150], [100, 200] ];
	let five = lobby.get("5-Minute Blind Rise"),
		ten = lobby.get("10-Round Blind Rise");
	assert.deepEqual(five.table.levels, schedule);
	assert.deepEqual(five.escalationView(), {
		unit: "minutes", every: 5, levels: schedule, level: 0,
		next: { sb: 15, bb: 30, at: five.createdAt + 5 * 60000, hand: null }
	});
	assert.deepEqual(ten.escalationView(), {
		unit: "rounds", every: 10, levels: schedule, level: 0,
		next: { sb: 15, bb: 30, at: null, hand: 11 }
	});

	let rows = lobby.list();
	assert.equal(rows.find(t => t.name === "House Table").home, true);
	assert.equal(rows.find(t => t.name === "5-Minute Blind Rise").home, false);

	// the lobby's own options shape the tables that carry no blinds of
	// their own; the schedule's tables open at their first pair whatever
	let high = fakeLobby({ smallBlind: 25, bigBlind: 50 });
	assert.equal(high.get("House Table").table.sb, 25);
	assert.equal(high.get("House Table").table.bb, 50);
	assert.equal(high.get("5-Minute Blind Rise").table.sb, 10, "the schedule's first pair opens the riser");

	// a second birth is refused: a seeded name is taken from the start
	assert.equal(lobby.createTable(lobby.homeName, {}).code, "exists");
});

test("lobby: the tables.json edges — junk skipped, home flagged, missing or corrupt", t => {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-tables-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	let file = name => path.join(dir, name),
		io = fakeIo(),
		options = Object.assign({}, DEFAULTS);

	fs.writeFileSync(file("good.json"), JSON.stringify({
		tables: [
			{ name: "Second", levels: "5/10, 10/20", escalation: { unit: "rounds", every: 3 } },
			{ name: "Flagged", home: true, smallBlind: 25, bigBlind: 50 },
			{ name: "", home: true },                                           // no name — junk
			{ name: "Bad Levels", levels: "nope" },                             // junk config
			{ name: "No Schedule", escalation: { unit: "rounds", every: 2 } }, // a trigger with nothing to climb
			"junk"                                                              // not an entry
		]
	}));

	let lobby = new Lobby({ io: io, sessions: new Sessions(), options: options, tablesPath: file("good.json") });
	assert.deepEqual(lobby.list().map(t => t.name), [ "Second", "Flagged" ], "the junk entries skip and the readable ones seed");
	assert.equal(lobby.homeName, "Flagged", "the home flag picks the home table");
	assert.equal(lobby.get("Flagged").table.sb, 25);
	assert.equal(lobby.get("Second").table.sb, 5, "the schedule's first pair opens the table");

	// every entry that seeded joins the delete's refusal set — home first
	// with its own word, the rest with `default`
	assert.equal(lobby.deleteTable("Flagged").code, "home");
	assert.equal(lobby.deleteTable("Second").code, "default");

	// a duplicate name: the first listing stands, and with no entry flagged
	// home the first table is home
	fs.writeFileSync(file("dup.json"), JSON.stringify({
		tables: [ { name: "Once", smallBlind: 10, bigBlind: 20 }, { name: "Once", smallBlind: 30, bigBlind: 60 } ]
	}));
	let dup = new Lobby({ io: io, sessions: new Sessions(), options: options, tablesPath: file("dup.json") });
	assert.equal(dup.get("Once").table.sb, 10, "the first listing stands");
	assert.equal(dup.homeName, "Once", "with none flagged, the first table is home");

	// a missing file seeds nothing, and tablesPath null opts out entirely —
	// the repo's file and all
	let empty = new Lobby({ io: io, sessions: new Sessions(), options: options, tablesPath: file("nope.json") });
	assert.equal(empty.list().length, 0, "a missing file seeds no tables");
	assert.equal(empty.homeName, null);
	let opted = new Lobby({ io: io, sessions: new Sessions(), options: options, tablesPath: null });
	assert.equal(opted.list().length, 0, "tablesPath null seeds nothing");

	// a corrupted file: the log's word, and no tables
	fs.writeFileSync(file("broken.json"), "{ broken json !!!");
	let broken = new Lobby({ io: io, sessions: new Sessions(), options: options, tablesPath: file("broken.json") });
	assert.equal(broken.list().length, 0);
	assert.equal(broken.homeName, null);
});

test("lobby: rooms default to 10/25 blinds", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate(lobby.homeName);
	assert.equal(room.table.sb, 10);
	assert.equal(room.table.bb, 25);
	assert.equal(lobby.getOrCreate(lobby.homeName), room, "the registry hands back the same room");

	// even without the lobby defaults, the table falls back to 10/25
	let bare = new Lobby({ io: fakeIo(), sessions: new Sessions(), options: {} });
	assert.equal(bare.getOrCreate("Bare").table.sb, 10);
	assert.equal(bare.getOrCreate("Bare").table.bb, 25);
});

test("lobby: lobby options configure the blinds of every new room", () => {
	let lobby = fakeLobby({ smallBlind: 25, bigBlind: 50 });
	let high = lobby.getOrCreate("High"),
		low = lobby.getOrCreate("Low");
	assert.equal(high.table.sb, 25);
	assert.equal(high.table.bb, 50);
	assert.equal(low.table.sb, 25);
	assert.equal(low.table.bb, 50);
});

test("lobby: getOrCreate takes per-table blinds overrides", () => {
	let lobby = fakeLobby({ smallBlind: 25, bigBlind: 50 });
	let high = lobby.getOrCreate("High"),
		loose = lobby.getOrCreate("Loose", { smallBlind: 5, bigBlind: 10 });

	assert.equal(high.table.sb, 25, "the default room is untouched");
	assert.equal(loose.table.sb, 5);
	assert.equal(loose.table.bb, 10);

	// an override only shapes the new room: its deps stay separate from the lobby's
	assert.equal(lobby.deps.options.bigBlind, 50);
	assert.equal(loose.deps.options.bigBlind, 10);
	assert.equal(lobby.getOrCreate("Loose"), loose, "the room is reused on later joins");
});

test("lobby: createTable validates the payload and configures the room", () => {
	let lobby = fakeLobby();

	let result = lobby.createTable("Esc", { levels: "10/25, 20/40", escalation: { unit: "rounds", every: 2 } });
	assert.equal(result.ok, true);
	assert.equal(result.name, "Esc");
	let room = lobby.get("Esc");
	assert.deepEqual(room.table.levels, [ [10, 25], [20, 40] ]);
	assert.equal(room.table.sb, 10, "the schedule's first pair opens the table");
	assert.equal(room.table.bb, 25);
	assert.deepEqual(room.escalationView(), {
		unit: "rounds", every: 2, levels: [ [10, 25], [20, 40] ], level: 0,
		next: { sb: 20, bb: 40, at: null, hand: 3 }
	});

	// the refusals: each leaves no table behind
	assert.equal(lobby.createTable("Esc", {}).code, "exists");
	assert.equal(lobby.createTable("  ").code, "bad-payload");
	assert.equal(lobby.createTable("x".repeat(33)).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { levels: "nope" }).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { smallBlind: -1 }).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { escalation: { unit: "rounds", every: 2 } }).code, "bad-payload", "a trigger needs a schedule");
	assert.equal(lobby.get("Bad"), undefined);

	// bare blinds, no schedule: a static room
	assert.equal(lobby.createTable("Plain", { smallBlind: 5, bigBlind: 10 }).ok, true);
	assert.equal(lobby.get("Plain").table.sb, 5);
	assert.equal(lobby.get("Plain").escalationView(), null);
	assert.equal(lobby.list().find(t => t.name === "Plain").escalation, null);

	// the join password: the room carries it, the registry's row flags the
	// table locked (the flag only — the password never rides the row), and a
	// table without one reads unlocked
	assert.equal(lobby.createTable("Lock", { password: "  s3cret  " }).ok, true, "the password travels trimmed");
	assert.equal(lobby.get("Lock").password, "s3cret");
	assert.equal(lobby.list().find(t => t.name === "Lock").locked, true);
	assert.equal(lobby.list().find(t => t.name === "Plain").locked, false);
	assert.equal("password" in lobby.list().find(t => t.name === "Lock"), false, "the registry carries no password");

	// the refusals: an empty or oversized one leaves no table behind
	assert.equal(lobby.createTable("Bad", { password: "" }).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { password: "   " }).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { password: 42 }).code, "bad-payload");
	assert.equal(lobby.createTable("Bad", { password: "x".repeat(65) }).code, "bad-payload");
	assert.equal(lobby.get("Bad"), undefined);
});

test("lobby: the escalating room's level follows the hands", () => {
	let lobby = fakeLobby();
	lobby.createTable("Esc", { levels: "10/25, 20/40, 30/60", escalation: { unit: "rounds", every: 1 } });
	let room = lobby.get("Esc");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bo");

	room.beginHand();
	assert.equal(room.table.level, 0);
	assert.equal(room.table.sb, 10);
	assert.ok(!room.log.some(e => /rise/.test(e.text)), "the opening hand posts the first level");

	// hand over hand, every hand climbs a level, and the rise is logged
	let blinds = [ [10, 25], [20, 40], [30, 60] ];
	for(let target of [ 1, 2 ]) {
		room.status = "showdown";
		room.nextHand();
		room.beginHand();
		assert.equal(room.table.level, target);
		assert.equal(room.table.sb, blinds[target][0]);
		assert.equal(room.table.bb, blinds[target][1]);
		assert.ok(room.log.some(e => e.text === "The blinds rise to " + blinds[target][0] + "/" + blinds[target][1]), "the rise is logged");
	}

	// the schedule's end holds: the last level never climbs past itself
	room.status = "showdown";
	room.nextHand();
	room.beginHand();
	assert.equal(room.table.level, 2);
	assert.equal(room.table.bb, 60);
	assert.equal(room.escalationView().next, null, "the last level announces no next");
});

test("lobby: the rise re-gates at the new blinds — the short stack sits out, the money holds", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank;
	lobby.createTable("Esc", { levels: "10/25, 15/30", escalation: { unit: "rounds", every: 1 } });
	let room = lobby.get("Esc");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bo");
	room.table.getPlayer("b").chips = 27;   // between the old and the new big blind

	// the hand count says the level rises; the deal re-gates at the new blinds.
	// The old shape evicted Bo through the engine's leave() — the one removal
	// path that never credits the bank — and dealt the lone survivor a hand
	room.table.round = 1;
	assert.equal(room.beginHand(), false, "the rise's re-gate holds the hand");
	assert.equal(room.status, "waiting");
	assert.equal(room.table.level, 1, "the rise landed…");
	assert.equal(room.table.bb, 30, "…at the new blinds");
	assert.ok(!room.log.some(l => /blinds rise/.test(l.text)), "the held gate logs no premature rise");

	let b = room.table.getPlayer("b");
	assert.ok(b, "the short stack keeps its seat");
	assert.equal(b.away, true, "and sits out at the new big blind");
	assert.equal(b.chips, 27, "its chips stay in the stack — no eviction, no leak");
	assert.equal(bank.balanceOf("b"), 0, "the bank never moved: the money stayed seated");
	assert.ok(room.log.some(l => /Bo is short of the big blind and sits out/.test(l.text)), "the sit-out is logged");

	// a topped-up stack brings the sitter back in, and the risen hand deals
	// (the top-up itself rides a buy-in now — the seat's own stack is the knob here)
	room.table.getPlayer("b").chips = 100;
	room.setAway("b", false);
	assert.equal(room.beginHand(), true, "the topped-up table deals at the risen blinds");
	assert.equal(room.status, "inhand");
	assert.equal(room.table.bb, 30);
	assert.equal(room.table.getPlayer("b").away, false);
});

test("lobby: the minutes trigger escalates on the wall clock", async () => {
	let lobby = fakeLobby();
	// a level every 0.002 minutes — 120ms, a minute shrunk for the test
	lobby.createTable("Clock", { levels: "10/25, 20/40", escalation: { unit: "minutes", every: 0.002 } });
	let room = lobby.get("Clock");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bo");

	room.beginHand();
	assert.equal(room.table.level, 0);
	let view = room.escalationView();
	assert.equal(view.next.at - room.createdAt, 120, "the next level's deadline is a minute off the room's birth");
	assert.equal(view.next.hand, null, "the clock's next is a time, not a hand");

	await new Promise(r => setTimeout(r, 130));
	room.status = "showdown";
	room.nextHand();
	room.beginHand();
	assert.equal(room.table.level, 1, "the clock carried the blinds up");
	assert.equal(room.table.bb, 40);
});

test("lobby: an emptied escalating table resets to the opening blinds", async () => {
	let lobby = fakeLobby();
	lobby.createTable("Esc", { levels: "10/25, 20/40, 30/60", escalation: { unit: "rounds", every: 1 } });
	let room = lobby.get("Esc");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bo");

	// two hands in, the level has climbed with them
	room.beginHand();
	assert.equal(room.table.level, 0);
	room.status = "showdown";
	room.nextHand();
	room.beginHand();
	assert.equal(room.table.level, 1, "the second hand climbed");

	// the last seat stands, between hands: the room stays on offer, and the
	// blinds fall back to the opening pair — the hand count zeroes with them
	room.status = "showdown";
	room.nextHand();
	room.standUp("a");
	room.standUp("b");
	assert.equal(lobby.get("Esc"), room, "the emptied room stays on offer");
	assert.equal(room.status, "waiting");
	assert.equal(room.table.level, 0);
	assert.equal(room.table.sb, 10);
	assert.equal(room.table.bb, 25);
	assert.equal(room.table.round, 0, "the hand count zeroes with the schedule");
	assert.equal(room.escalationView().next.hand, 2, "the schedule's next hand counts from the reset");

	// the fresh joiners deal at the opening level again
	seat(lobby, room, "c", "Cy");
	seat(lobby, room, "d", "Dee");
	room.beginHand();
	assert.equal(room.status, "inhand");
	assert.equal(room.table.level, 0, "the first fresh hand deals at the opening blinds");

	// a static table's emptying resets nothing — there is no schedule to climb
	lobby.createTable("Plain", { smallBlind: 5, bigBlind: 10 });
	let plain = lobby.get("Plain");
	seat(lobby, plain, "e", "Ed");
	seat(lobby, plain, "f", "Fay");
	plain.standUp("e");
	plain.standUp("f");
	assert.equal(lobby.get("Plain"), plain, "the emptied static room stays too");
	assert.equal(plain.table.sb, 5);
	assert.equal(plain.table.bb, 10);

	// the minutes table's wall clock re-zeros with the emptying: a level's
	// worth of wall clock passed before the room emptied, and without the
	// re-zero the next deal would jump the clock's level — with it, the
	// first fresh hand deals at the opening level
	lobby.createTable("Clock", { levels: "10/25, 20/40", escalation: { unit: "minutes", every: 0.002 } });
	let clock = lobby.get("Clock");
	seat(lobby, clock, "g", "Gus");
	seat(lobby, clock, "h", "Hal");
	clock.beginHand();
	await new Promise(r => setTimeout(r, 130));
	clock.status = "showdown";
	clock.nextHand();
	let born = clock.createdAt;
	clock.standUp("g");
	clock.standUp("h");
	assert.ok(clock.createdAt > born, "the clock re-zeros with the emptying");
	seat(lobby, clock, "i", "Ivy");
	seat(lobby, clock, "j", "Jim");
	clock.beginHand();
	assert.equal(clock.table.level, 0, "the re-zeroed clock deals the opening level");
});

test("lobby: the snapshot carries the escalation view", () => {
	let lobby = fakeLobby();
	lobby.createTable("Esc", { levels: "10/25, 20/40", escalation: { unit: "minutes", every: 1 } });
	let s = lobby.get("Esc").snapshot("nobody");
	assert.deepEqual(s.escalation.levels, [ [10, 25], [20, 40] ]);
	assert.equal(s.escalation.level, 0);
	assert.equal(s.escalation.next.hand, null);
	assert.ok(s.escalation.next.at > Date.now());

	// a static table's snapshot carries no view at all
	assert.equal(lobby.getOrCreate("House Table").snapshot("nobody").escalation, null);
});

test("lobby: deleteTable takes the table with its players seated", () => {
	let noted = [],
		saves = 0,
		emitted = [],
		io = {
			to: id => ({ emit: (msg, data) => emitted.push([ id, msg, data ]) }),
			emit: () => {},
			sockets: { sockets: new Map() }
		},
		sessions = new Sessions(),
		lobby = new Lobby({ io: io, sessions: sessions, options: Object.assign({}, DEFAULTS), ledger: { noteChange: ( id, from, to ) => noted.push([ id, from, to ]), save: () => saves++ } });

	let room = lobby.getOrCreate("High Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bo");
	room.table.players[0].chips = 123;

	let result = lobby.deleteTable("High Table");
	assert.equal(result.ok, true);
	assert.equal(result.players, 2, "the seated came along for the ride");
	assert.equal(lobby.get("High Table"), undefined);
	assert.deepEqual(noted, [], "the sweep settles nothing — the stacks live in the run");
	assert.equal(saves, 0);

	// the sweep: the sessions go, and every bound window is told
	assert.equal(sessions.get("a"), undefined);
	assert.equal(sessions.get("b"), undefined);
	assert.ok(emitted.some(e => e[0] === "sock-a" && e[1] === "error" && e[2].code === "table-gone"));
	assert.ok(emitted.some(e => e[0] === "sock-b" && e[1] === "error" && e[2].code === "table-gone"));

	// the home table refuses, seated or not — and the refusal lands ahead of
	// the sweep: the room, the seat, and the session stay
	let home = lobby.get(lobby.homeName);
	seat(lobby, home, "h", "Hank");
	let before = emitted.length;
	assert.equal(lobby.deleteTable(lobby.homeName).code, "home");
	assert.equal(lobby.get(lobby.homeName), home, "the home room stays");
	assert.equal(home.table.players.length, 1, "the seated stay seated");
	assert.equal(sessions.get("h").tableName, home.name, "the bound session stays bound");
	assert.equal(emitted.length, before, "no sweep rides the refusal");

	// the file's other tables refuse too, with their own word: the seed is
	// the boot's, not the run's — only the create line's tables delete
	assert.equal(lobby.deleteTable("5-Minute Blind Rise").code, "default");
	assert.ok(lobby.get("5-Minute Blind Rise"), "the riser stays");
	assert.equal(lobby.deleteTable("10-Round Blind Rise").code, "default");
	lobby.getOrCreate("Fresh Table");
	assert.equal(lobby.deleteTable("Fresh Table").ok, true, "a table the file never named deletes");

	// the close refuses the seed's rooms with the same words — the home
	// first with its own, seated or not — and still takes an empty table
	// the file never named
	assert.equal(lobby.closeTable(lobby.homeName).code, "home");
	assert.equal(lobby.closeTable("5-Minute Blind Rise").code, "default");
	lobby.getOrCreate("Fresh Table");
	assert.equal(lobby.closeTable("Fresh Table").ok, true, "an empty table the file never named closes");

	assert.equal(lobby.deleteTable("Nope").code, "not-found");
	assert.equal(lobby.deleteTable("").code, "bad-payload");
});

test("lobby: the state snapshot exposes the table blinds", () => {
	let lobby = fakeLobby({ smallBlind: 15, bigBlind: 30 });
	let s = lobby.getOrCreate("Odd").snapshot("nobody");
	assert.equal(s.sb, 15);
	assert.equal(s.bb, 30);
});

test("lobby: list() carries name, players, status, and blinds", () => {
	let lobby = fakeLobby();
	let house = lobby.getOrCreate("House Table"),
		high = lobby.getOrCreate("High Table", { smallBlind: 25, bigBlind: 50 });

	house.joinPlayer("a", "Ann");
	high.joinPlayer("b", "Bo");
	high.joinPlayer("c", "Cy");

	let list = lobby.list();
	assert.equal(list.length, 4, "the three seeded defaults and the new table");

	let houseRow = list.find(t => t.name === "House Table"),
		highRow = list.find(t => t.name === "High Table");
	assert.deepEqual(houseRow, { name: "House Table", players: 1, max: 9, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true });
	assert.deepEqual(highRow, { name: "High Table", players: 2, max: 9, status: "waiting", sb: 25, bb: 50, escalation: null, locked: false, home: false, default: false });
});

test("lobby: broadcastTables pushes the registry to every socket", () => {
	let emitted = [];
	let io = { to: () => ({ emit: () => {} }), emit: (msg, data) => emitted.push([ msg, data ]) };
	let lobby = new Lobby({ io: io, sessions: new Sessions(), options: Object.assign({}, DEFAULTS) });

	let room = lobby.get(lobby.homeName);
	room.joinPlayer("a", "Ann");

	lobby.broadcastTables();
	assert.equal(emitted.length, 2, "the connected players ride the registry's push");
	assert.equal(emitted[0][0], "tables");
	assert.deepEqual(emitted[0][1][0], { name: "House Table", players: 1, max: 9, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true });
	assert.deepEqual(emitted[0][1].slice(1).map(r => r.name), [ "5-Minute Blind Rise", "10-Round Blind Rise" ]);
	assert.deepEqual(emitted[1], [ "players", [] ], "no session bound, nobody connected");

	// emptying and removing a room reaches the watchers too: a non-home one
	// goes with its sweep, and the home room's own removal is spared — the
	// room and its sessions stay, the registry rebroadcasts without a sweep
	room.table.stand("a");
	let other = lobby.getOrCreate("High Table");
	lobby.remove(other);
	lobby.remove(room);
	assert.equal(emitted.length, 6);
	assert.equal(lobby.get(lobby.homeName), room, "the home room's removal is spared");
	assert.deepEqual(emitted[4][1][0], { name: "House Table", players: 0, max: 9, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true });
	assert.deepEqual(emitted[4][1].slice(1).map(r => r.name), [ "5-Minute Blind Rise", "10-Round Blind Rise" ]);
	assert.deepEqual(emitted[5], [ "players", [] ]);
});

test("lobby: connectedPlayers lists the live sockets by their table", () => {
	let lobby = fakeLobby();
	let house = lobby.get(lobby.homeName),
		high = lobby.getOrCreate("High Table");

	// a seated player at each table and the watch: the seat's name plain —
	// a sitting-out seat included — the watcher cued
	seat(lobby, house, "a", "Ann");
	seat(lobby, high, "b", "Bo");
	high.joinPlayer("c", "Cy");
	high.setAway("c", true);                                                 // sitting out, the seat stays
	lobby.deps.sessions.bind("c", "Cy", "sock-c", high.name);
	lobby.deps.sessions.bind("w", "Wendy", "sock-w", house.name, "spectator");

	// Ann's window drops into the reconnect grace: the seat holds, the
	// socket is gone, and the lobby's list is the live ones alone
	lobby.deps.sessions.disconnect(lobby.deps.sessions.get("a"));

	// the admin's end-session leaves a seatless player session behind: Dee's
	// seat stands, the session stays with its socket — and the column reads
	// the seat it holds, not the session's type: watching, not seated
	high.joinPlayer("d", "Dee");
	lobby.deps.sessions.bind("d", "Dee", "sock-d", high.name);
	assert.deepEqual(lobby.endSession("d"), { ok: true, name: "Dee" });
	assert.ok(lobby.deps.sessions.get("d"), "the ended seat keeps its session while the socket lives");

	assert.deepEqual(lobby.connectedPlayers(), [
		{ id: "b", name: "Bo", table: "High Table", status: "seated" },
		{ id: "c", name: "Cy", table: "High Table", status: "seated" },
		{ id: "d", name: "Dee", table: "High Table", status: "watching" },
		{ id: "w", name: "Wendy", table: "House Table", status: "watching" }
	], "sorted by table, then name; the disconnected seat waits off the list, the seatless session reads as the watch");
});

test("lobby: the lobby browsers ride the players' lists — presence, not sessions", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank,
		house = lobby.get(lobby.homeName);
	seat(lobby, house, "a", "Ann");

	// the presence's changed flags: a new browser is news, a re-browse of
	// the same pair is not, and a changed name is
	assert.equal(lobby.notePresence("sock-w", "w", "Wendy"), true);
	assert.equal(lobby.notePresence("sock-w", "w", "Wendy"), false, "the same pair re-browsing is no news");
	assert.equal(lobby.notePresence("sock-w", "w", "Wendy II"), true, "a changed name is");
	assert.equal(lobby.forgetPresence("sock-w"), true);
	assert.equal(lobby.forgetPresence("sock-w"), false, "the gone browser forgets nothing twice");

	// the column: the browser's row reads "lobby" where a table would, and
	// the empty table name sorts ahead of the tables'
	lobby.notePresence("sock-w", "w", "Wendy");
	lobby.notePresence("sock-x", "x", "Xan");
	assert.deepEqual(lobby.connectedPlayers(), [
		{ id: "w", name: "Wendy", table: "", status: "lobby" },
		{ id: "x", name: "Xan", table: "", status: "lobby" },
		{ id: "a", name: "Ann", table: "House Table", status: "seated" }
	]);

	// the dedupe: a browser whose id a live session already carries hides —
	// two windows of one browser read as the one player the seat shows
	lobby.notePresence("sock-w2", "a", "Ann");
	assert.equal(lobby.connectedPlayers().filter(p => p.id === "a").length, 1, "the seat's row stands alone");
	lobby.forgetPresence("sock-w2");

	// the roster: the browser rides beside the seats — table and status
	// "lobby", the chips the bank's balance (the lazy grant mints the fresh
	// entry), sorted by name and appended after the seats
	let roster = lobby.roster();
	assert.deepEqual(roster.find(p => p.id === "w"), {
		id: "w", name: "Wendy", table: "lobby", status: "lobby",
		chips: GRANT, wager: null, total: null, away: null, connected: true
	}, "the browser's row carries the bank's balance");
	assert.ok(roster.findIndex(p => p.id === "w") > roster.findIndex(p => p.id === "a"), "the browsers ride after the seats");
	assert.equal(bank.balanceOf("x"), GRANT, "the roster's read granted Xan's fresh entry");
});

test("lobby: a spectator snapshot carries no hole cards, not even at showdown", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Watch");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	room.beginHand();

	// mid-hand: the owner sees her cards, the rest of the table does not
	let mine = room.snapshot("a");
	assert.equal(mine.spectator, false);
	assert.equal(mine.you.hand.length, 2);
	assert.equal(mine.players.find(p => p.id === "b").hand, null);

	// the spectator watches the same table: seats, wagers, blinds — no cards
	let spec = room.snapshot("watcher");
	assert.equal(spec.spectator, true);
	assert.equal(spec.you, null);
	assert.equal(spec.players.length, 2, "the spectator holds no seat");
	assert.equal(spec.pot.inFront, 35, "the posted blinds are visible");
	assert.deepEqual(spec.board, room.table.cards, "the board rides along");
	assert.ok(spec.players.every(p => p.hand === null), "no hole cards for a spectator");

	// …and the reveal stays hidden at showdown too
	room.status = "showdown";
	spec = room.snapshot("watcher");
	assert.ok(spec.players.every(p => p.hand === null), "the showdown reveal skips spectators");
});

test("lobby: a folded player's snapshot carries no hand, never the Fold sentinel", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Fold");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	room.beginHand();

	// whoever holds the turn folds; heads-up that ends the hand at once
	let turn = room.snapshot("a").turn;
	assert.equal(room.applyAction(turn, "fold").ok, true);
	assert.equal(room.status, "showdown", "the folder was the last live player");

	// the engine left ["Fold", 0] on the folder — the snapshot must not:
	// a client handed the sentinel draws images/Fold.svg and breaks
	let folded = room.snapshot("a").players.find(p => p.id === turn);
	assert.equal(folded.hand, null, "the folded seat carries no hand at the reveal");
	assert.equal(room.snapshot(turn).you.hand, null, "the folder's own view carries no hand");

	// the win was uncontested: the survivor's cards stay hidden from the
	// table — nobody saw a showdown, so nobody gets a reveal
	let other = turn === "a" ? "b" : "a",
		winner = room.snapshot(other);
	assert.equal(room.snapshot(turn).players.find(p => p.id !== turn).hand, null, "the uncontested winner's cards stay hidden from the folder");
	assert.equal(winner.you.hand.length, 2, "the winner still sees their own hand");

	// and the activity log names the win without a hand rank
	let last = room.log[room.log.length - 1];
	assert.equal(last.kind, "result");
	assert.match(last.text, /wins \d+ chips$/, "no rank rides an uncontested win");

	// the uncontested win's show: the winner may put their hand up for the
	// table, once — the folder holds no won hand to show
	assert.equal(room.snapshot(other).you.showable, true, "the winner may show");
	assert.equal(room.snapshot(turn).you.showable, false, "the folder holds no won hand");
	assert.equal(room.setShow(turn).code, "rejected");

	let res = room.setShow(other);
	assert.equal(res.ok, true);
	assert.equal(room.snapshot(turn).players.find(p => p.id === other).hand.length, 2, "the show reveals the winner's hand to the table");
	assert.equal(room.snapshot(other).you.showable, false, "the button steps aside once the hand is shown");
	let shown = room.snapshot(other).players.find(p => p.id === other);
	assert.equal(room.log[room.log.length - 1].text, shown.name + " shows " + shown.hand.join(" "), "the log names the shown cards");
});

// force the felt mid-hand and finish it through the lobby's own path
function showdown (room, setup) {
	let t = room.table;
	t.button = 0;
	setup(t);
	t.pot = t.players.map(p => [ 0, 4, p.name, p.total ]);
	t.result();
	t.payouts();
	room.onHandOver();
	return room.log[room.log.length - 1];
}

test("lobby: a split result names every winner with their own amount", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Split");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	room.beginHand();

	let last = showdown(room, t => {
		t.button = 1; // the winners read from the seat left of the button: Ann first
		t.cards = ["9H", "7D", "4C", "2S", "3H"];
		t.players[0].hand = ["AH", "KD"]; t.players[0].total = 100; t.players[0].chips = 900;
		t.players[1].hand = ["AS", "KC"]; t.players[1].total = 100; t.players[1].chips = 900;
	});

	assert.equal(last.kind, "result");
	assert.equal(last.text, "Ann and Bob split 200 chips (Ann: 100, Bob: 100) — Ace high");
});

test("lobby: side pots to different winners still read as a split", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Side");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cal");
	room.beginHand();

	// Ann wins the main pot, Bob the side pot outright, Cal folded: no single
	// pot has more than one winner, yet the hand was shared
	let last = showdown(room, t => {
		t.cards = ["AH", "KH", "9H", "5H", "2H"];
		t.players[0].hand = ["QH", "TH"]; t.players[0].total = 100; t.players[0].chips = 900; // flush A,K,Q,T,9
		t.players[1].hand = ["QS", "TS"]; t.players[1].total = 300; t.players[1].chips = 700; // plays the board flush
		t.players[2].hand = ["JS", "JC"]; t.players[2].total = 300; t.players[2].chips = 700;
		t.players[2].folded = true;
	});

	assert.equal(last.kind, "result");
	assert.equal(last.text, "Ann and Bob split 700 chips (Ann: 300, Bob: 400) — Ace-high flush");
});

test("lobby: a contested showdown reveals the live hands and offers nothing to show", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Contested");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cal");
	room.beginHand();

	// Cal folds; Ann and Bob reach the reveal
	let last = showdown(room, t => {
		t.cards = ["AH", "KH", "9H", "5H", "2H"];
		t.players[0].hand = ["QH", "TH"]; t.players[0].total = 100; t.players[0].chips = 900;
		t.players[1].hand = ["QS", "TS"]; t.players[1].total = 100; t.players[1].chips = 900;
		t.players[2].hand = ["JS", "JC"]; t.players[2].total = 100; t.players[2].chips = 900;
		t.players[2].folded = true;
	});
	assert.ok(last, "the hand resolved");

	// the reveal is the default: every live hand rides the snapshot, and
	// nothing carries a show button — a contested win has no hidden hand
	assert.equal(room.snapshot("b").players.find(p => p.id === "a").hand.length, 2);
	assert.equal(room.snapshot("a").you.showable, false);
	assert.equal(room.snapshot("b").you.showable, false);
	assert.equal(room.snapshot("c").you.showable, false, "the folder holds no won hand");

	// refusals: the contested reveal, and any phase but the showdown
	let res = room.setShow("a");
	assert.equal(res.ok, false);
	assert.equal(res.code, "rejected");
	room.status = "waiting";
	res = room.setShow("a");
	assert.equal(res.ok, false);
	assert.equal(res.code, "no-hand");

	// the next hand starts the room over
	room.shown.add("a");
	room.status = "waiting";
	assert.equal(room.beginHand(), true);
	assert.equal(room.shown.size, 0, "the shown set resets with the new hand");
});

test("lobby: sync delivers snapshots to spectator sockets", () => {
	let sent = new Map();
	let io = {
		to: id => ({ emit: (msg, data) => {
			if(!sent.has(id)) sent.set(id, []);
			sent.get(id).push([ msg, data ]);
		} }),
		emit: () => {}
	};
	let sessions = new Sessions();
	let room = new Lobby({ io: io, sessions: sessions, options: Object.assign({}, DEFAULTS) }).getOrCreate("Watch");

	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	sessions.bind("a", "Ann", "sock-a", "Watch");
	sessions.bind("w", "Wendy", "sock-w", "Watch", "spectator");

	room.sync();

	let forAnn = sent.get("sock-a"),
		forWendy = sent.get("sock-w");
	assert.ok(forAnn && forAnn.length === 1 && forAnn[0][0] === "state");
	assert.equal(forAnn[0][1].spectator, false);
	assert.ok(forWendy && forWendy.length === 1 && forWendy[0][0] === "state");
	assert.equal(forWendy[0][1].spectator, true);
	assert.equal(forWendy[0][1].you, null);
	assert.equal(forWendy[0][1].players.length, 2);

	// a spectator of another table is left alone; a seated session is too
	sessions.bind("w2", "Walt", "sock-w2", "Elsewhere", "spectator");
	sessions.bind("b", "Bob", "sock-b", "Watch");
	sent.clear();
	room.sync();
	assert.equal(sent.has("sock-w2"), false, "other tables' spectators are skipped");
	assert.equal(sent.has("sock-a"), true);
	assert.equal(sent.has("sock-b"), true);
});

test("lobby: a busted rejoiner sits out instead of dealing a one-player hand", () => {
	let lobby = new Lobby({
		io: fakeIo(),
		sessions: new Sessions(),
		ledger: { noteChange: () => {}, save: () => {} },
		options: Object.assign({}, DEFAULTS)
	});

	// the leave → rejoin scenario: the stands empty the home room, which
	// stays put — a room outlives its players, and only the admin's close
	// and delete take a room down — so the rejoin resumes the same room at
	// a fresh buy-in, the stacks living in the run and not in a file; there
	// is no rebuild beat, the room was never gone
	let room = lobby.get(lobby.homeName);
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	room.standUp("a");
	room.standUp("b");
	assert.equal(lobby.get(lobby.homeName), room, "the emptied room stays");
	assert.equal(room.status, "waiting", "the emptied room waits");

	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	assert.equal(room.table.getPlayer("a").chips, 1000, "the rejoin takes a fresh buy-in");

	// the busted stack now arrives by the seat's own: the stack ground to zero,
	// as a bust would leave it
	room.table.getPlayer("a").chips = 0;

	// beginHand sits the short stack out before the two-player check instead
	// of letting blinds() evict mid-start and deal Bob a hand of one
	assert.equal(room.beginHand(), false, "one solvent player is not a hand");
	assert.equal(room.status, "waiting");
	assert.equal(room.table.players.length, 2, "the busted seat stays — sitting out");
	assert.equal(room.table.getPlayer("a").away, true);
	assert.equal(room.table.betting, null, "nothing was dealt");
	assert.ok(room.log.some(l => /Ann is out of chips and sits out/.test(l.text)), "the sit-out is logged");

	// a real second player still gets a hand — the start gate's other half,
	// every seat connected
	lobby.deps.sessions.bind("b", "Bob", "sock-b", room.name);
	room.joinPlayer("c", "Cy");
	lobby.deps.sessions.bind("c", "Cy", "sock-c", room.name);
	assert.equal(room.beginHand(), true);
	assert.equal(room.status, "inhand");
	assert.equal(room.table.players.length, 3, "the sitter keeps her seat through the deal");
	assert.equal(room.table.getPlayer("a").hand.length, 0, "the sitter draws no hand");
});

test("lobby: the start gate holds a disconnected seat, and names it", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	room.joinPlayer("b", "Bob");    // no session: the seat reads as disconnected

	assert.equal(room.beginHand(), false, "a hand never deals to an away seat");
	assert.equal(room.status, "waiting");
	assert.equal(room.table.betting, null, "nothing was dealt");

	let refusal = room.startRefusal();
	assert.equal(refusal.code, "disconnected");
	assert.match(refusal.message, /the hand waits for Bob to reconnect/);

	// the reconnect satisfies the gate, and the hand starts
	lobby.deps.sessions.bind("b", "Bob", "sock-b", room.name);
	assert.equal(room.startRefusal(), null);
	assert.equal(room.beginHand(), true);
});

test("lobby: setAway validates, logs, rides the snapshot, and is idempotent", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");

	let miss = room.setAway("nobody", true);
	assert.equal(miss.ok, false);
	assert.equal(miss.code, "not-seated", "a seatless session holds no toggle");

	assert.equal(room.setAway("a", true).ok, true);
	assert.equal(room.table.getPlayer("a").away, true);
	assert.ok(room.log.some(l => l.text === "Ann sits out" && l.kind === "leave"), "the sitting-out is logged");

	// the same word twice is a no-op — no second line, no churn
	let before = room.log.length;
	assert.equal(room.setAway("a", true).ok, true);
	assert.equal(room.log.length, before, "the toggle is idempotent");

	// the flag rides every viewer's seat rows
	let snap = room.snapshot("b");
	assert.equal(snap.players.find(p => p.id === "a").away, true);
	assert.equal(snap.players.find(p => p.id === "b").away, false);

	// and back
	assert.equal(room.setAway("a", false).ok, true);
	assert.equal(room.table.getPlayer("a").away, false);
	assert.ok(room.log.some(l => l.text === "Ann is back" && l.kind === "join"), "the way back is logged");
});

test("lobby: the admin's sit-out logs once — the attributed line stands, the toggle's stays quiet", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");

	assert.equal(lobby.sitOut("a").ok, true);
	assert.equal(room.table.getPlayer("a").away, true, "the seat sits out");
	assert.ok(room.log.some(l => l.text === "The admin sits out Ann" && l.kind === "info"), "the admin's word is logged");
	assert.equal(room.log.filter(l => l.text === "Ann sits out").length, 0, "the toggle's own line would say it twice — one line, not two");

	// the player's own toggle logs as ever — the way back is the toggle's word
	room.setAway("a", false);
	assert.ok(room.log.some(l => l.text === "Ann is back" && l.kind === "join"), "the toggle's line stands for the player's own hand");
});

test("lobby: the start gate counts the live seats — sitters-out hold no start", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");

	// three seats, one sitting out: the table rolls on without the sitter
	room.setAway("c", true);
	assert.equal(room.startRefusal(), null, "two live seats start");

	assert.equal(room.beginHand(), true);
	assert.equal(room.status, "inhand");
	assert.equal(room.table.getPlayer("c").hand.length, 0, "the sitter draws no hand");
	assert.equal(room.table.getPlayer("c").wager, 0, "the sitter posts no blind");
	assert.equal(room.table.players.filter(p => p.wager > 0).length, 2, "exactly the two live blinds posted");
});

test("lobby: the sitter moves the gate's count — the countdown dies and re-arms", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	room.scheduleStart();
	assert.ok(room.startsAt, "the countdown arms with two live seats");

	// Bob sits out: one live seat — the gate refuses, and the armed countdown
	// is cancelled rather than left advertising a start it cannot make
	room.setAway("b", true);
	assert.equal(room.startsAt, null, "the sitter empties the gate");
	assert.equal(room.startTimer, null, "the armed timer goes with it");
	assert.equal(room.startRefusal().code, "too-few");

	// and back in: the countdown arms again
	room.setAway("b", false);
	assert.ok(room.startsAt, "the way back re-arms the countdown");
	room.cancelStart();
});

test("lobby: setAway mid-hand folds the seat's live hand — its turn passes on the spot", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");
	assert.equal(room.beginHand(), true);

	// Ann holds the button's lead; her sitting out folds her live hand now
	// instead of crawling out on the turn timer
	assert.equal(room.table.betting.current, room.seatOf("a"), "Ann is to act");
	room.setAway("a", true);

	assert.equal(room.table.getPlayer("a").folded, true);
	assert.equal(room.status, "inhand", "the hand rolls on");
	assert.equal(room.table.betting.current, room.seatOf("b"), "the turn passed to the next seat that can act");
	assert.ok(room.turnEndsAt, "the next seat's clock arms at once");
	assert.ok(room.log.some(l => l.text === "Ann folds" && l.kind === "action"), "the fold is logged");
});

test("lobby: setAway mid-hand off-turn folds and lets the street repair itself", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");
	assert.equal(room.beginHand(), true);
	assert.equal(room.applyAction("a", "call").ok, true);   // Ann completes; Bob to act
	assert.equal(room.table.betting.current, room.seatOf("b"));

	// Cy sits out off-turn: his live hand folds, the street carries on
	room.setAway("c", true);
	assert.equal(room.table.getPlayer("c").folded, true);
	assert.equal(room.status, "inhand");
	assert.equal(room.table.betting.current, room.seatOf("b"), "the turn stays where it was");
	assert.ok(room.log.some(l => l.text === "Cy folds" && l.kind === "action"));
});

test("lobby: setAway folds the hand down when the last live seat folds", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");
	assert.equal(room.beginHand(), true);
	assert.equal(room.applyAction("a", "call").ok, true);

	room.setAway("b", true);   // Bob folds on his turn
	room.setAway("c", true);   // Cy folds off-turn — the pot is Ann's uncontested
	assert.equal(room.status, "showdown");
	assert.equal(room.table.byFold, true);
	assert.deepEqual(room.lastResult.winners, [ "Ann" ]);
});

test("lobby: the way back mid-hand deals the next hand, not this one", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	seat(lobby, room, "a", "Ann");
	seat(lobby, room, "b", "Bob");
	seat(lobby, room, "c", "Cy");
	assert.equal(room.beginHand(), true);
	assert.equal(room.applyAction("a", "call").ok, true);

	room.setAway("c", true);   // Cy folds off-turn
	room.setAway("c", false);  // back in: no hand, no repair — the seat sits this one out

	assert.equal(room.status, "inhand");
	assert.equal(room.table.getPlayer("c").away, false);
	assert.equal(room.table.getPlayer("c").folded, true, "the fold rides with the toggle out");
	assert.equal(room.table.getPlayer("c").hand[0], "Fold", "the hand stays folded until the next deal");
});

test("lobby: a mid-hand leaver's chips stay at the table; the rejoin rebuys", () => {
	let lobby = fakeLobby();

	let room = lobby.getOrCreate("House Table");
	room.joinPlayer("p", "P");       // the fresh buy-in at the seat
	room.joinPlayer("q", "Q");
	lobby.deps.sessions.bind("p", "P", "sock-p", room.name);
	lobby.deps.sessions.bind("q", "Q", "sock-q", room.name);
	room.beginHand();                // heads-up: p (the button) posts the SB
	room.applyAction("p", "call");   // p completes to the BB: 25 committed

	// p leaves mid-hand: the 25 wagers turn into dead money, the hand ends
	room.standUp("p");
	assert.equal(room.status, "showdown");
	assert.equal(room.table.getPlayer("p"), undefined, "p is off the table");

	// q takes the pot including the dead money: the table conserves its chips
	assert.equal(room.table.getPlayer("q").chips, 1025);

	// the rejoin is a fresh buy-in, not a resume: the cashed-out 975 has
	// nowhere to be found — the file holds no stacks
	room.joinPlayer("p", "P");
	assert.equal(room.table.getPlayer("p").chips, 1000, "the rejoin rebuys at the default");
});

test("lobby: a seated player cannot rename onto another name", () => {
	let room = fakeLobby().getOrCreate("House Table");
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");

	assert.equal(room.joinPlayer("a", "Bob"), null, "the clash is refused");
	assert.equal(room.table.getPlayer("a").name, "Ann", "the seat keeps its name");

	assert.ok(room.joinPlayer("a", "Alice"), "a free name renames fine");
	assert.equal(room.table.getPlayer("a").name, "Alice");
});

test("lobby: the admin roster lists every seated player across the tables", () => {
	let lobby = fakeLobby();
	lobby.getOrCreate("House").joinPlayer("a", "Ann");
	lobby.getOrCreate("House").joinPlayer("b", "Bob");
	lobby.getOrCreate("High").joinPlayer("c", "Cy");
	lobby.deps.sessions.bind("a", "Ann", "sock-a", "House", "player");

	let roster = lobby.roster();
	assert.equal(roster.length, 3);

	let ann = roster.find(p => p.id === "a");
	assert.deepEqual(
		{ table: ann.table, status: ann.status, chips: ann.chips, wager: ann.wager, connected: ann.connected },
		{ table: "House", status: "waiting", chips: 1000, wager: 0, connected: true });
	assert.equal(roster.find(p => p.id === "b").connected, false, "an unbound session reads as disconnected");
	assert.equal(roster.find(p => p.id === "c").table, "High");
});

test("lobby: setBalance edits the bank outright, notes the ledger, tabled 'bank'", t => {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-lobby-bank-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	let noted = [],
		saves = 0;
	let lobby = new Lobby({
		io: fakeIo(),
		sessions: new Sessions(),
		bank: new BankStore(path.join(dir, "bank.json")),
		ledger: {
			noteChange: ( id, from, to, name, table ) => noted.push([ id, from, to, name, table ]),
			save: () => saves++
		},
		options: Object.assign({}, DEFAULTS)
	});
	let room = lobby.getOrCreate("House Table");
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	assert.equal(lobby.deps.bank.balanceOf("a"), 0, "the fresh seats emptied the bank into the stacks");

	assert.deepEqual(lobby.setBalance("a", 2500), { ok: true, balance: 2500 });
	assert.equal(lobby.deps.bank.balanceOf("a"), 2500, "the bank carries the new balance");
	assert.equal(room.table.getPlayer("a").chips, GRANT, "the seated stack rides untouched — the next buy-in carries the figure");
	assert.equal(saves, 1, "the note is flushed");
	assert.deepEqual(noted, [ [ "a", 0, 2500, "Ann", "bank" ] ], "the edit rides the ledger, before, after, name, and the bank's own table");

	// the same value again costs the ledger nothing
	lobby.setBalance("a", 2500);
	assert.equal(saves, 1);
	assert.deepEqual(noted, [ [ "a", 0, 2500, "Ann", "bank" ] ], "an unchanged balance is no change");

	// an id the bank does not know is no bank entry — no junk minted for a typo
	assert.equal(lobby.setBalance("nobody", 10).code, "not-found");
	assert.equal(noted.length, 1, "the refusal notes nothing");

	// refusals
	assert.equal(lobby.setBalance("", 10).code, "bad-payload");
	assert.equal(lobby.setBalance("a", 1.5).code, "bad-payload");
	assert.equal(lobby.setBalance("a", -1).code, "bad-payload");
	assert.equal(lobby.setBalance("a", undefined).code, "bad-payload");

	// a bankless lobby holds no accounts at all
	let bare = fakeLobby();
	assert.equal(bare.setBalance("a", 10).code, "not-found");
});

test("lobby: resetAll walks every live stack to the default, one ledger entry each", () => {
	let saves = 0, noted = [];
	let lobby = new Lobby({
		io: fakeIo(),
		sessions: new Sessions(),
		ledger: {
			noteChange: ( id, from, to, name, table ) => noted.push([ id, from, to, name, table ]),
			save: () => saves++
		},
		options: Object.assign({}, DEFAULTS)
	});
	let house = lobby.getOrCreate("House Table");
	house.joinPlayer("a", "Ann");
	house.joinPlayer("b", "Bob");
	house.table.getPlayer("a").chips = 900;
	house.table.getPlayer("b").chips = 1500;
	house.table.getPlayer("b").away = true;   // a sitting-out seat holds a seated stack all the same
	let high = lobby.getOrCreate("High");
	high.joinPlayer("c", "Cy");
	high.table.getPlayer("c").chips = 300;

	let result = lobby.resetAll();
	assert.deepEqual(result, { ok: true, chips: 1000, players: 3, bank: 0 }, "the count covers the seated, the sitter included");
	assert.deepEqual(noted, [ [ "a", 900, 1000, "Ann", "House Table" ], [ "b", 1500, 1000, "Bob", "House Table" ], [ "c", 300, 1000, "Cy", "High" ] ],
		"each reset stack rides the ledger, before, after, name, and its own table");
	assert.equal(house.table.getPlayer("a").chips, 1000);
	assert.equal(house.table.getPlayer("b").chips, 1000, "the sitter's stack is reset too");
	assert.equal(high.table.getPlayer("c").chips, 1000);
	assert.equal(saves, 1, "the walk is flushed once");
	assert.ok(house.log.some(l => /The admin resets every stack to 1000 chips/.test(l.text)), "the table logs the reset");
	assert.ok(high.log.some(l => /The admin resets every stack to 1000 chips/.test(l.text)));

	// an empty room logs nothing of its own, and the count stays the players
	lobby.getOrCreate("Empty");
	let empty = lobby.get("Empty");
	assert.deepEqual(lobby.resetAll(), { ok: true, chips: 1000, players: 3, bank: 0 });
	assert.equal(empty.log.length, 0, "the empty room logs nothing");
	assert.equal(noted.length, 3, "stacks already at the default are no change");
	assert.equal(saves, 1, "and nothing new is dirty");

	// a lobby without a store still resets the live stacks
	let bare = fakeLobby();
	let room = bare.getOrCreate("Bare");
	room.joinPlayer("x", "Xed");
	room.table.getPlayer("x").chips = 70;
	assert.deepEqual(bare.resetAll(), { ok: true, chips: 1000, players: 1, bank: 0 });
	assert.equal(room.table.getPlayer("x").chips, 1000);
});

test("lobby: the roster flags sitting-out players, and the toggle brings them back", () => {
	let noted = [];
	let lobby = new Lobby({
		io: fakeIo(),
		sessions: new Sessions(),
		ledger: {
			noteChange: ( id, from, to, name, table ) => noted.push([ id, from, to, name, table ]),
			save: () => {}
		},
		options: Object.assign({}, DEFAULTS)
	});
	let room = lobby.getOrCreate("House Table");
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");

	// Ann drops below the big blind: the sit-out keeps her seat, on the
	// roster as ever, flagged away
	room.table.getPlayer("a").chips = 5;
	room.sitOutShortStacks();

	let roster = lobby.roster();
	assert.equal(roster.length, 2);
	let sitter = roster.find(p => p.id === "a");
	assert.deepEqual(
		{ name: sitter.name, table: sitter.table, status: sitter.status, chips: sitter.chips, away: sitter.away },
		{ name: "Ann", table: "House Table", status: "waiting", chips: 5, away: true });
	assert.equal(roster.find(p => p.id === "b").away, false);
	assert.ok(room.log.some(l => /Ann is short of the big blind and sits out/.test(l.text)), "the sit-out is logged");

	// the topped-up stack — the seat carries it, still sitting out; the
	// player's own toggle is the way back in (a real top-up rides a buy-in
	// now, the bank being the admin's one chip edit — the seat's own stack
	// is the knob these roster tests turn)
	room.table.getPlayer("a").chips = 500;
	let topped = lobby.roster().find(p => p.id === "a");
	assert.equal(topped.chips, 500);
	assert.equal(topped.away, true, "the top-up does not un-sit the seat");

	// the toggle brings the seat back in: one row, live again
	room.setAway("a", false);
	roster = lobby.roster();
	assert.equal(roster.length, 2, "no double listing");
	assert.equal(roster.find(p => p.id === "a").away, false);
	assert.equal(roster.find(p => p.id === "a").chips, 500, "the seat carries the topped-up stack");
	assert.ok(room.log.some(l => /Ann is back/.test(l.text)), "the return is logged");
});

test("lobby: a sitting-out player's snapshot keeps the seat, flagged away", () => {
	let sent = new Map();
	let io = {
		to: id => ({ emit: (msg, data) => {
			if(!sent.has(id)) sent.set(id, []);
			sent.get(id).push([ msg, data ]);
		} }),
		emit: () => {}
	};
	let sessions = new Sessions(),
		lobby = new Lobby({
			io: io,
			sessions: sessions,
			ledger: { noteChange: () => {}, save: () => {} },
			options: Object.assign({}, DEFAULTS)
		}),
		room = lobby.getOrCreate("House Table"),
		last = id => {
			let a = sent.get(id);
			return a[a.length - 1][1];
		};

	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	sessions.bind("a", "Ann", "sock-a", "House Table", "player");
	sessions.bind("b", "Bob", "sock-b", "House Table", "player");

	// Ann busts below the big blind: the sit-out reaches her socket as the
	// same seat's view — the seat stays, flagged, no hole cards, and the
	// stand's sit-down view is gone from the wire entirely
	room.table.getPlayer("a").chips = 5;
	room.sitOutShortStacks();
	room.sync();

	let sitterSnap = last("sock-a");
	assert.equal(sitterSnap.spectator, false);
	assert.equal(sitterSnap.you.seat, 0, "the seat stays");
	assert.equal(sitterSnap.you.hand, null, "the sitter holds no hand");
	assert.equal(sitterSnap.players.find(p => p.id === "a").away, true);
	assert.equal(sitterSnap.stood, undefined, "the stand view is gone");

	// the seated player's snapshot carries the flag per seat, as ever
	assert.equal(last("sock-b").players.find(p => p.id === "b").away, false);

	// a topped-up stack syncs the sitter's chips live — the seat still sits out
	// (the top-up itself rides a buy-in now; the seat's own stack is the knob here)
	room.table.getPlayer("a").chips = 500;
	room.sync();
	sitterSnap = last("sock-a");
	assert.equal(sitterSnap.players.find(p => p.id === "a").chips, 500);
	assert.equal(sitterSnap.players.find(p => p.id === "a").away, true);

	// a spectator of the same table is a watcher, seatless
	sessions.bind("w", "Wendy", "sock-w", "House Table", "spectator");
	room.sync();
	let watchSnap = last("sock-w");
	assert.equal(watchSnap.spectator, true);
	assert.equal(watchSnap.you, null);

	// the toggle brings the seat back in: the sitter is a player again,
	// same seat, no stand view anywhere on the way
	room.setAway("a", false);
	sitterSnap = last("sock-a");
	assert.equal(sitterSnap.players.find(p => p.id === "a").away, false);
	assert.equal(sitterSnap.spectator, false);
	assert.equal(sitterSnap.you.seat, 0, "the same seat");
	assert.equal(sitterSnap.stood, undefined);
});

// ---- the bank: the players' off-table money beside the run-only stacks ----

function bankedLobby (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-lobby-bank-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return new Lobby({
		io: fakeIo(),
		sessions: new Sessions(),
		bank: new BankStore(path.join(dir, "bank.json")),
		options: Object.assign({}, DEFAULTS)
	});
}

test("lobby: the bank funds the buy-in — grant, partial seat, and the resume's stillness", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank,
		room = lobby.get(lobby.homeName);

	// the fresh seat's buy-in: the lazy grant opens at the default, and the
	// seat takes min(balance, default) — the full buy-in on a first seat
	let a = room.joinPlayer("a", "Ann");
	assert.equal(a.chips, GRANT, "the fresh grant seats the full buy-in");
	assert.equal(bank.balanceOf("a"), 0, "the bank emptied into the seat");

	// the resume's stillness: a re-join onto the same seat within the run
	// moves nothing — the grace and the reconnect ride the seat, not the bank
	let again = room.joinPlayer("a", "Ann");
	assert.equal(again, a, "the resume hands back the same seat");
	assert.equal(bank.balanceOf("a"), 0, "and the bank did not move");

	// the partial seat: a balance below the default seats short, and the
	// short-stack rule owns a seat below the blind from here
	room.joinPlayer("b", "Bob");            // the full buy-in first…
	room.table.getPlayer("b").chips = 250; // …a stack ground down, as a bust would leave it
	room.standUp("b");
	assert.equal(bank.balanceOf("b"), 250, "the leaver's 250-stack cashed out onto the emptied entry");
	let b = room.joinPlayer("b", "Bob");
	assert.equal(b.chips, 250, "the short balance seats the partial 250");
	assert.equal(bank.balanceOf("b"), 0, "and the bank empties behind the seat");

	// the fatter balance still seats the buy-in, not the fortune
	bank.credit("b", 5000, "Bob");
	room.standUp("b");                     // the 250 rides back: 5250 in the bank
	let b2 = room.joinPlayer("b", "Bob");
	assert.equal(b2.chips, GRANT, "the seat takes the buy-in, not the fortune");
	assert.equal(bank.balanceOf("b"), 4250, "the remainder stays in the bank");
});

test("lobby: the join's own chips ask for the buy-in — clamped, junked, and no ride on a resume", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank,
		room = lobby.get(lobby.homeName);

	// the lazy grant opens at the default, and the ask seats its own figure
	let a = room.joinPlayer("a", "Ann", 400);
	assert.equal(a.chips, 400, "the ask seats its own figure");
	assert.equal(bank.balanceOf("a"), 600, "the seat debits the ask, not the balance");

	// the ask above the grant still seats — the balance is the ceiling, and
	// only the balance (a fatter balance set up through the admin's own edit)
	room.standUp("a");                     // the 400 rides back: 1000 in the bank
	lobby.setBalance("a", 5000);
	let a2 = room.joinPlayer("a", "Ann", 3000);
	assert.equal(a2.chips, 3000, "an ask past the default seats past it, the balance permitting");
	assert.equal(bank.balanceOf("a"), 2000);

	// an ask above the balance clamps to the balance
	room.standUp("a");                     // the 3000 rides back: 5000
	let a3 = room.joinPlayer("a", "Ann", 9000);
	assert.equal(a3.chips, 5000, "the ceiling is the balance alone");
	assert.equal(bank.balanceOf("a"), 0);

	// the zero ask seats nothing — the short-stack rule owns the seat from there
	room.standUp("a");
	let a4 = room.joinPlayer("a", "Ann", 0);
	assert.equal(a4.chips, 0, "the zero ask seats at nothing");
	assert.equal(bank.balanceOf("a"), 5000, "and the bank never moved");

	// a junk ask reads as none: the seat takes the default, as unasked ever did
	room.standUp("a");
	let a5 = room.joinPlayer("a", "Ann", 1.5);
	assert.equal(a5.chips, GRANT, "the junk ask rides the default");
	assert.equal(bank.balanceOf("a"), 4000, "the default debits, as the unasked seat ever did");
	room.standUp("a");
	let a6 = room.joinPlayer("a", "Ann", -50);
	assert.equal(a6.chips, GRANT, "the negative ask rides the default too");

	// the resume rides no buy-in: the held seat keeps its stack whatever the ask
	let held = a6.chips;
	let a7 = room.joinPlayer("a", "Ann", 50);
	assert.equal(a7, a6, "the resume hands back the same seat");
	assert.equal(a7.chips, held, "the seat's stack is untouched by the ask");
});

test("lobby: the leave's cash-out rides the bank — between hands and mid-hand alike", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank,
		room = lobby.get(lobby.homeName);

	// the between-hands leave: the whole stack rides back
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
	room.standUp("a");
	assert.equal(bank.balanceOf("a"), GRANT, "the untouched buy-in cashed out whole");
	room.standUp("b");
	assert.equal(bank.balanceOf("b"), GRANT, "and the second seat too");

	// the mid-hand leave: the street wagers turn into dead money, and what
	// leaves is the chips — the same number the replay records carry
	room.joinPlayer("p", "P");
	room.joinPlayer("q", "Q");
	lobby.deps.sessions.bind("p", "P", "sock-p", room.name);
	lobby.deps.sessions.bind("q", "Q", "sock-q", room.name);
	room.beginHand();                 // heads-up: p (the button) posts the SB, q the BB
	room.applyAction("p", "raise", 50);
	room.applyAction("q", "call");    // both at 50 committed; the street moves on
	room.standUp("p");                // p leaves: the wagers are dead money, the hand ends
	assert.equal(room.table.getPlayer("q").chips, 1050, "q takes the pot — the dead money included");
	assert.equal(bank.balanceOf("p"), 950, "p's stand cashed the stack beside the posted blinds");
});

test("lobby: the delete cashes its seated players out", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank;

	lobby.createTable("Gone", {});
	let room = lobby.get("Gone");
	room.joinPlayer("a", "Ann");     // the fresh grant seats the buy-in
	room.joinPlayer("b", "Bob");
	bank.credit("b", 500, "Bob");    // off-table money beside the seat
	room.table.getPlayer("a").chips = 300;

	assert.equal(lobby.deleteTable("Gone").ok, true);
	assert.equal(bank.balanceOf("a"), 300, "the deleted room's seated stack cashed out");
	assert.equal(bank.balanceOf("b"), GRANT + 500, "and the seat's stack beside the entry's money");

	// the close's walk is the no-op it reads as: an empty room credits nothing
	lobby.createTable("Empty", {});
	lobby.deleteTable("Empty");
	assert.equal(bank.balanceOf("nobody"), GRANT, "the empty room's walk granted nothing — no players, no entries");
});

test("lobby: the spared home's remove credits nothing — the walk rides the exit", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank;
	let room = lobby.get(lobby.homeName);
	room.joinPlayer("a", "Ann");
	room.table.getPlayer("a").chips = 300;

	// the home guard spares the room with its players seated, so the credit
	// walk must ride the room's actual exit: a walk ahead of the guard would
	// credit the seated stack while the seat lives on
	lobby.remove(room);
	assert.equal(lobby.get(lobby.homeName), room, "the spared home stays");
	assert.equal(room.table.getPlayer("a").chips, 300, "and its seat with it");
	assert.equal(bank.balanceOf("a"), 0, "the seated stack was not credited");

	// and a second remove credits nothing twice either
	lobby.remove(room);
	assert.equal(bank.balanceOf("a"), 0, "no double-credit on a second remove");
});

test("lobby: the halt cashes the seated out — wealth rides across the restart", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank;

	lobby.createTable("High", {});
	lobby.get("High").joinPlayer("a", "Ann");
	let house = lobby.get(lobby.homeName);
	house.joinPlayer("b", "Bob");
	house.joinPlayer("c", "Cy");
	house.table.getPlayer("b").chips = 425;   // a ground-down stack, as a hand would leave it
	bank.credit("out", 700, "Dee");           // off-table money the halt leaves alone

	lobby.halt();
	assert.equal(bank.balanceOf("a"), GRANT, "the home seat's untouched buy-in cashed out");
	assert.equal(bank.balanceOf("b"), 425, "the ground-down stack cashed out as it stood");
	assert.equal(bank.balanceOf("out"), GRANT + 700, "the off-table money sits where it was — the halt credits seats only");
	assert.equal(bank.bank.size, 4, "the halt walked the seats and made no entries of its own");
	assert.equal(fs.existsSync(bank.filePath), true, "and the walk's flush lands the file");
});

test("lobby: resetAll normalizes the bank beside the stacks", t => {
	let lobby = bankedLobby(t),
		bank = lobby.deps.bank;

	lobby.createTable("High", {});
	let high = lobby.get("High");
	high.joinPlayer("a", "Ann");     // seated: the stack rides back to the default…
	bank.credit("a", 3000, "Ann");   // …with off-table money beside it
	bank.credit("gone", 700, "Cy");  // unseated: the entry returns to the grant whole

	let ack = lobby.resetAll();
	assert.equal(ack.ok, true);
	assert.equal(ack.bank, 2, "the two entries moved — Ann's zeroed, Cy's returned");
	assert.equal(high.table.getPlayer("a").chips, GRANT, "the seated stack rides back to the default");
	assert.equal(bank.balanceOf("a"), 0, "the seated player's bank zeroes: the stack carries the wealth");
	assert.equal(bank.balanceOf("gone"), GRANT, "the unseated entry returns to the grant");
});

test("lobby: a bankless lobby behaves exactly as ever", () => {
	let lobby = fakeLobby(),
		room = lobby.get(lobby.homeName);
	let a = room.joinPlayer("a", "Ann");
	assert.equal(a.chips, GRANT, "the default buy-in, as the engine's own");
	room.standUp("a");
	let b = room.joinPlayer("b", "Bob");
	assert.equal(b.chips, GRANT, "the rejoin rebuys at the default — no bank, no memory");
	assert.deepEqual(lobby.resetAll(), { ok: true, chips: GRANT, players: 1, bank: 0 }, "the reset's bank half reads zero");
});
