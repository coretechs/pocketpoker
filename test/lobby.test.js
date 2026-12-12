// test/lobby.test.js — the lobby registry and per-room table configuration.
//
// Rooms only need io to emit logs and snapshots; a stub keeps them off the
// wire so the blinds plumbing can be checked without sockets. The session
// registry is the real one: sync() walks its sessions to find spectators.

const test = require("node:test");
const assert = require("node:assert/strict");
const { Lobby, DEFAULTS } = require("../server/lobby.js");
const { Sessions } = require("../server/connection.js");

function fakeIo () {
	return { to: () => ({ emit: () => {} }), emit: () => {} };
}

function fakeLobby (options) {
	return new Lobby({ io: fakeIo(), sessions: new Sessions(), options: Object.assign({}, DEFAULTS, options) });
}

test("lobby: rooms default to 10/25 blinds", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	assert.equal(room.table.sb, 10);
	assert.equal(room.table.bb, 25);
	assert.equal(lobby.getOrCreate("House Table"), room, "the registry hands back the same room");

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
	assert.equal(list.length, 2);

	let houseRow = list.find(t => t.name === "House Table"),
		highRow = list.find(t => t.name === "High Table");
	assert.deepEqual(houseRow, { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 });
	assert.deepEqual(highRow, { name: "High Table", players: 2, status: "waiting", sb: 25, bb: 50 });
});

test("lobby: broadcastTables pushes the registry to every socket", () => {
	let emitted = [];
	let io = { to: () => ({ emit: () => {} }), emit: (msg, data) => emitted.push([ msg, data ]) };
	let lobby = new Lobby({ io: io, sessions: new Sessions(), options: Object.assign({}, DEFAULTS) });

	let room = lobby.getOrCreate("House Table");
	room.joinPlayer("a", "Ann");

	lobby.broadcastTables();
	assert.equal(emitted.length, 1);
	assert.equal(emitted[0][0], "tables");
	assert.deepEqual(emitted[0][1], [ { name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25 } ]);

	// emptying and removing the room reaches the watchers too
	room.status = "waiting";
	room.table.stand("a");
	lobby.remove(room);
	assert.equal(emitted.length, 2);
	assert.deepEqual(emitted[1][1], []);
});

test("lobby: a spectator snapshot carries no hole cards, not even at showdown", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("Watch");
	room.joinPlayer("a", "Ann");
	room.joinPlayer("b", "Bob");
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

test("lobby: sync delivers snapshots to spectator sockets", () => {
	let sent = new Map();
	let io = {
		to: id => ({ emit: (msg, data) => {
			if(!sent.has(id)) sent.set(id, []);
			sent.get(id).push([ msg, data ]);
		} })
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