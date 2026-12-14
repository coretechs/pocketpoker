// test/connection.test.js — the session registry's bindings and reverse index.
//
// Sessions answers two questions — by playerId and by socket id — and the
// reverse index (socketId → playerId, the network-race audit's D) must
// follow every rebinding path: bind, rebind, disconnect, delete. It is
// what makes the handlers' per-message me() resolution O(1) where the
// registry walk did it per message.

const test = require("node:test");
const assert = require("node:assert/strict");
const { Sessions } = require("../server/connection.js");

test("sessions: the reverse index answers bySocket and follows the bindings", () => {
	let sessions = new Sessions();

	sessions.bind("p1", "Ada", "sock-1", "House Table", "player");
	sessions.bind("p2", "Bob", "sock-2", "House Table", "spectator");
	assert.equal(sessions.bySocket("sock-1").id, "p1");
	assert.equal(sessions.bySocket("sock-2").id, "p2");
	assert.equal(sessions.bySocket("sock-9"), undefined, "an unknown socket misses");

	// a rebind to a new socket moves the entry: the old id misses, the new hits
	sessions.bind("p1", "Ada", "sock-3", "High Table", "player");
	assert.equal(sessions.bySocket("sock-1"), undefined, "the old socket id goes with the rebind");
	assert.equal(sessions.bySocket("sock-3").id, "p1");
	assert.equal(sessions.bySocket("sock-3").tableName, "High Table");

	// a rebind onto the same socket keeps the entry
	sessions.bind("p2", "Bob", "sock-2", "House Table", "spectator");
	assert.equal(sessions.bySocket("sock-2").id, "p2");

	// disconnect detaches the socket: a late message on it must miss, not
	// resolve to a seatless session — the seat itself stays
	sessions.disconnect(sessions.get("p1"));
	assert.equal(sessions.bySocket("sock-3"), undefined);
	assert.equal(sessions.get("p1").socketId, null);

	// delete takes the session and its index entry with it
	sessions.bind("p1", "Ada", "sock-4", "High Table", "player");
	sessions.delete("p1");
	assert.equal(sessions.bySocket("sock-4"), undefined);
	assert.equal(sessions.get("p1"), undefined);
	assert.equal(sessions.delete("nobody"), undefined, "an unknown delete is a no-op");
});

test("sessions: a rebind onto a fresh socket leaves the replaced one no ghost", () => {
	let sessions = new Sessions();

	// the replaced-window shape: a second socket binds the same identity —
	// the old socket's index entry goes with the rebind, so the old
	// socket's late messages (a disconnect handler's me(), a straggler's
	// action) find nothing instead of the live session
	sessions.bind("p1", "Ada", "sock-1", "House Table", "player");
	sessions.bind("p1", "Ada", "sock-2", "House Table", "player");
	assert.equal(sessions.bySocket("sock-1"), undefined, "the replaced socket answers nothing");
	assert.equal(sessions.bySocket("sock-2").id, "p1", "the live socket answers the session");
});