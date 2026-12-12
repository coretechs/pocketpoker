// test/lobby.test.js — the lobby registry and per-room table configuration.
//
// Rooms only need io to emit logs and snapshots; a stub keeps them off the
// wire so the blinds plumbing can be checked without sockets.

const test = require("node:test");
const assert = require("node:assert/strict");
const { Lobby, DEFAULTS } = require("../server/lobby.js");

function fakeIo () {
	return { to: () => ({ emit: () => {} }) };
}

function fakeLobby (options) {
	return new Lobby({ io: fakeIo(), sessions: new Map(), options: Object.assign({}, DEFAULTS, options) });
}

test("lobby: rooms default to 10/25 blinds", () => {
	let lobby = fakeLobby();
	let room = lobby.getOrCreate("House Table");
	assert.equal(room.table.sb, 10);
	assert.equal(room.table.bb, 25);
	assert.equal(lobby.getOrCreate("House Table"), room, "the registry hands back the same room");

	// even without the lobby defaults, the table falls back to 10/25
	let bare = new Lobby({ io: fakeIo(), sessions: new Map(), options: {} });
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