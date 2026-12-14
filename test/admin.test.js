// test/admin.test.js — the admin back-office page under jsdom.
//
// The page's socket is a fake that records emitted intents and answers acks
// from a per-test script; the DOM comes from the real html/admin.html, and
// admin.js is re-imported fresh per test. Covers the gate, the roster, the
// tables panel, the sessions view, the stacks-file browser, and the toolbar.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const HTML = fs.readFileSync(path.join(__dirname, "..", "html", "admin.html"), "utf8");

// the fake socket admin.js binds to on first import
const fake = {
	handlers: {},
	sent: [],
	acks: {},              // msg → ack, or (payload) → ack
	on (ev, fn) { fake.handlers[ev] = fn; },
	emit (msg, payload, ack) {
		fake.sent.push({ msg: msg, payload: payload });
		let answer = fake.acks[msg];
		if(typeof answer === "function") answer = answer(payload);
		if(ack) ack(answer !== undefined ? answer : { ok: true });
	}
};
global.io = () => fake;

let loadCount = 0;

async function harness (storedPassword) {
	let dom = new JSDOM(HTML, { url: "http://localhost:8442/admin" });
	global.window = dom.window;
	global.document = dom.window.document;
	global.sessionStorage = dom.window.sessionStorage;
	if(storedPassword !== undefined) dom.window.sessionStorage.setItem("adminPassword", storedPassword);
	fake.sent.length = 0;
	fake.acks = {};

	await import("../client/admin.js?v=" + (++loadCount));
	return {
		dom: dom,
		$: id => dom.window.document.getElementById(id),
		session: dom.window.sessionStorage,
		rows: () => [ ...dom.window.document.querySelectorAll("#rosterBody tr") ],
		tableRows: () => [ ...dom.window.document.querySelectorAll("#tablesBody tr") ],
		sessionRows: () => [ ...dom.window.document.querySelectorAll("#sessionsBody tr") ],
		stackRows: () => [ ...dom.window.document.querySelectorAll("#stacksBody tr") ],
		ledgerRows: () => [ ...dom.window.document.querySelectorAll("#ledgerBody tr") ]
	};
}

const settle = () => new Promise(r => setTimeout(r, 0));

// roster rows shaped like server/lobby.js roster()
const players = [
	{ id: "a", name: "Ann", table: "House Table", status: "waiting", chips: 1000, wager: 0, total: 0, connected: true },
	{ id: "b", name: "Bob", table: "High Table", status: "inhand", chips: 850, wager: 50, total: 125, connected: false }
];

const cells = tr => [ ...tr.querySelectorAll("td") ].map(td => td.textContent);

// the buttons of a row, by label
const button = (tr, label) => [ ...tr.querySelectorAll("button") ].find(b => b.textContent === label);

test("admin: the gate signs in, the roster renders, and overrides and sits go out", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = payload => payload.password === "s3cret" ?
		{ ok: true, players: players } :
		{ ok: false, code: "bad-password", message: "wrong password" };
	fake.acks.adminRoster = { ok: true, players: players };
	fake.acks.adminSetChips = payload => payload.chips === 2500 ?
		{ ok: true, chips: 2500 } :
		{ ok: false, code: "bad-payload", message: "bad chips" };
	fake.acks.adminSitOut = { ok: true, name: "Ann" };
	fake.acks.adminKick = { ok: true, name: "Ann" };

	// sign in through the gate
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	assert.equal($("gate").hidden, true);
	assert.equal($("panel").hidden, false);
	assert.equal(h.session.getItem("adminPassword"), "s3cret", "the password is stored for the next socket");

	// the roster renders as keyed rows: dot, name, table, status, chips, bet
	let rows = h.rows();
	assert.equal(rows.length, 2);
	assert.deepEqual(cells(rows[0]).slice(0, 6), [ "●", "Ann", "House Table", "waiting", "1000", "" ]);
	assert.deepEqual(cells(rows[1]).slice(0, 6), [ "○", "Bob", "High Table", "in hand", "850", "bet 50" ]);
	assert.equal(rows[0].querySelector("td").className, "on");
	assert.equal(rows[1].querySelector("td").className, "off");

	// a seated row offers Sit out; a server push updates the rows in place, and
	// a leaver's row drops
	fake.handlers.adminRoster([ players[0], Object.assign({}, players[1], { chips: 900 }) ]);
	assert.equal(h.rows()[1].querySelectorAll("td")[4].textContent, "900");
	fake.handlers.adminRoster([ players[0] ]);
	assert.equal(h.rows().length, 1, "the leaver's row is gone");

	// a sitting-out player keeps the seat's row, with nothing left to sit out
	// — but the kick still stands, seat or no seat
	fake.handlers.adminRoster([ players[0], { id: "c", name: "Cy", table: "High Table", status: "waiting", chips: 0, wager: 0, total: 0, away: true, connected: false } ]);
	let sitterRow = h.rows()[1];
	assert.deepEqual(cells(sitterRow).slice(0, 6), [ "○", "Cy", "High Table", "waiting", "0", "" ]);
	assert.equal(button(sitterRow, "Sit out").hidden, true, "a sitting-out player holds nothing to sit out");
	assert.equal(button(sitterRow, "Kick").hidden, false, "a sitting-out player can still be kicked");

	// a bad input never leaves the page
	let input = h.rows()[0].querySelector("input");
	input.value = "-5";
	button(h.rows()[0], "Set").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "adminSetChips"), false);
	assert.match($("adminMsg").textContent, /whole number/);

	// the override: type a stack, press Set
	input.value = "2500";
	button(h.rows()[0], "Set").click();
	await settle();

	let set = fake.sent.find(x => x.msg === "adminSetChips");
	assert.deepEqual(set.payload, { playerId: "a", chips: 2500 });
	assert.equal($("adminMsg").textContent, "Ann set to 2500 chips");
	assert.equal(input.value, "", "the input clears after a set");

	// the sit-out: press Sit out on the seated row
	button(h.rows()[0], "Sit out").click();
	await settle();
	let sit = fake.sent.find(x => x.msg === "adminSitOut");
	assert.deepEqual(sit.payload, { playerId: "a" });
	assert.equal($("adminMsg").textContent, "Ann sits out");

	// the kick: press Kick on the seated row
	button(h.rows()[0], "Kick").click();
	await settle();
	let kicked = fake.sent.find(x => x.msg === "adminKick");
	assert.deepEqual(kicked.payload, { playerId: "a" });
	assert.equal($("adminMsg").textContent, "Ann is kicked");

	// a reconnect re-signs the stored password automatically
	fake.sent.length = 0;
	fake.handlers.connect();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminLogin").payload, { password: "s3cret" });
});

test("admin: refusals surface at the gate, and a lost session returns there", async () => {
	let h = await harness();
	let $ = h.$;

	// a wrong password keeps the gate, and nothing is stored
	fake.acks.adminLogin = { ok: false, code: "bad-password", message: "wrong password" };
	$("adminPassword").value = "nope";
	$("adminLogin").click();
	await settle();
	assert.equal($("gate").hidden, false, "the gate stays");
	assert.equal($("gateMsg").textContent, "⚠ wrong password");
	assert.equal(h.session.getItem("adminPassword"), null);

	// signed in off the login ack; then the server says not-admin: back to the gate
	let h2 = await harness();
	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminSetChips = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	h2.$("adminPassword").value = "s3cret";
	h2.$("adminLogin").click();
	await settle();
	assert.equal(h2.$("gate").hidden, true);
	assert.equal(h2.rows().length, 2, "the roster came with the login ack");

	h2.rows()[0].querySelector("input").value = "10";
	button(h2.rows()[0], "Set").click();
	await settle();
	assert.equal(h2.$("gate").hidden, false, "the gate returns");
	assert.equal(h2.$("panel").hidden, true);
	assert.equal(h2.$("gateMsg").textContent, "⚠ session lost — sign in again");

	// the same for a sit-out
	let h3 = await harness();
	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminSitOut = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	h3.$("adminPassword").value = "s3cret";
	h3.$("adminLogin").click();
	await settle();
	button(h3.rows()[0], "Sit out").click();
	await settle();
	assert.equal(h3.$("gate").hidden, false, "the gate returns on a lost session too");
});

test("admin: the tables panel starts, closes, and follows pushes", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: [] };
	fake.acks.adminTables = { ok: true, tables: [
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true },
		{ name: "Ghost Table", players: 0, status: "waiting", sb: 5, bb: 10, escalation: null, locked: false, home: false },
		{ name: "Busy Table", players: 1, status: "inhand", sb: 10, bb: 25, escalation: null, locked: false, home: false }
	] };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.tableRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(0, 4), [ "House Table", "waiting", "2", "10/25" ]);
	assert.deepEqual(cells(rows[1]).slice(0, 4), [ "Ghost Table", "waiting", "0", "5/10" ]);
	assert.deepEqual(cells(rows[2]).slice(0, 4), [ "Busy Table", "in hand", "1", "10/25" ]);

	// the gates mirror the server's: start wants waiting + two players,
	// close wants an empty table, and the home row's close and delete are
	// dead whatever it holds — the server refuses both with `home`
	assert.equal(button(rows[0], "Start").disabled, false);
	assert.equal(button(rows[0], "Close").disabled, true);
	assert.match(button(rows[0], "Close").title, /permanent/);
	assert.equal(button(rows[0], "Delete").disabled, true);
	assert.match(button(rows[0], "Delete").title, /permanent/);
	assert.equal(button(rows[1], "Start").disabled, true);
	assert.equal(button(rows[1], "Close").disabled, false);
	assert.equal(button(rows[1], "Delete").disabled, false, "a non-home empty table deletes");
	assert.equal(button(rows[2], "Start").disabled, true);
	assert.equal(button(rows[2], "Close").disabled, true);

	// the actions go out by table name
	button(rows[0], "Start").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminStartTable").payload, { name: "House Table" });
	assert.equal($("adminMsg").textContent, "Starting House Table");

	button(rows[1], "Close").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminCloseTable").payload, { name: "Ghost Table" });
	assert.equal($("adminMsg").textContent, "Closed Ghost Table");

	// a server push updates the rows in place, and a closed table's row drops
	fake.handlers.adminTables([
		{ name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true },
		{ name: "Busy Table", players: 1, status: "inhand", sb: 10, bb: 25, escalation: null, locked: false, home: false }
	]);
	assert.equal(h.tableRows().length, 2, "the closed table's row is gone");
	assert.equal(h.tableRows()[0].querySelectorAll("td")[2].textContent, "1");
	assert.equal(button(h.tableRows()[0], "Start").disabled, true, "one player cannot start");
});

test("admin: the tables panel creates tables and deletes them seated or not", async () => {
	let h = await harness();
	let $ = h.$;

	let tables = [
		{ name: "Esc Table", players: 1, status: "waiting", sb: 20, bb: 40, locked: true, home: false,
			escalation: { unit: "rounds", every: 2, levels: [ [10, 25], [20, 40], [30, 60] ], level: 1, next: { sb: 30, bb: 60, at: null, hand: 5 } } },
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true }
	];
	fake.acks.adminLogin = { ok: true, players: [] };
	fake.acks.adminTables = () => ({ ok: true, tables: tables });
	fake.acks.adminCreateTable = payload => payload.name === "Nope" ?
		{ ok: false, code: "exists", message: "a table named Nope already exists" } :
		{ ok: true, name: payload.name };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.tableRows();
	assert.equal(rows.length, 2);

	// the escalating row shows its place in the schedule; the schedule itself
	// rides the cell's title
	assert.equal(rows[0].querySelectorAll("td")[3].textContent, "20/40 (2/3)");
	assert.match(rows[0].querySelectorAll("td")[3].title, /10\/25, 20\/40, 30\/60/);
	assert.equal(rows[1].querySelectorAll("td")[3].textContent, "10/25");
	assert.equal(rows[1].querySelectorAll("td")[3].title, "");

	// the locked table's row carries the padlock on its name; the open one stays bare
	assert.equal(rows[0].querySelectorAll("td")[0].textContent, "🔒 Esc Table");
	assert.match(rows[0].querySelectorAll("td")[0].title, /Password protected/);
	assert.equal(rows[1].querySelectorAll("td")[0].textContent, "House Table");
	assert.equal(rows[1].querySelectorAll("td")[0].title, "");

	// the delete goes out for a seated table too — the button never waits —
	// while the home row's close and delete stay dead
	assert.equal(button(rows[0], "Delete").disabled, false);
	assert.equal(button(rows[1], "Close").disabled, true);
	assert.equal(button(rows[1], "Delete").disabled, true);
	button(rows[0], "Delete").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminDeleteTable").payload, { name: "Esc Table" });
	assert.equal($("adminMsg").textContent, "Deleted Esc Table");

	// the create line: name, schedule, and trigger
	$("tableAddName").value = "  Big Stack  ";
	$("tableAddLevels").value = "10/25, 20/40";
	$("tableAddUnit").value = "rounds";
	$("tableAddEvery").value = "3";
	$("tableAddCreate").click();
	await settle();
	assert.deepEqual(fake.sent.filter(x => x.msg === "adminCreateTable").pop().payload, {
		name: "Big Stack",
		levels: "10/25, 20/40",
		escalation: { unit: "rounds", every: 3 }
	});
	assert.equal($("adminMsg").textContent, "Created Big Stack");
	assert.equal($("tableAddName").value, "", "the line clears for the next table");

	// bare blinds travel as numbers; no schedule, no trigger
	$("tableAddName").value = "Plain";
	$("tableAddSb").value = "25";
	$("tableAddBb").value = "50";
	$("tableAddCreate").click();
	await settle();
	assert.deepEqual(fake.sent.filter(x => x.msg === "adminCreateTable").pop().payload, { name: "Plain", smallBlind: 25, bigBlind: 50 });

	// minutes with no count means one-minute intervals — the default the hint promises
	$("tableAddName").value = "Clock";
	$("tableAddLevels").value = "10/25, 20/40";
	$("tableAddUnit").value = "minutes";
	$("tableAddCreate").click();
	await settle();
	assert.deepEqual(fake.sent.filter(x => x.msg === "adminCreateTable").pop().payload.escalation, { unit: "minutes", every: 1 });

	// the password field locks the table when filled — trimmed — and the line
	// clears it for the next table
	$("tableAddName").value = "VIP";
	$("tableAddPw").value = "  s3cret  ";
	$("tableAddCreate").click();
	await settle();
	assert.deepEqual(fake.sent.filter(x => x.msg === "adminCreateTable").pop().payload, { name: "VIP", password: "s3cret" });
	assert.equal($("adminMsg").textContent, "Created VIP");
	assert.equal($("tableAddPw").value, "", "the password clears with the rest of the line");

	// an empty password field travels as no password at all
	$("tableAddName").value = "Open";
	$("tableAddCreate").click();
	await settle();
	assert.deepEqual(fake.sent.filter(x => x.msg === "adminCreateTable").pop().payload, { name: "Open" });

	// a nameless create never leaves the page
	fake.sent.length = 0;
	$("tableAddName").value = "  ";
	$("tableAddCreate").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "adminCreateTable"), false);
	assert.match($("adminMsg").textContent, /name is required/);

	// the server's refusal rides the message line
	$("tableAddName").value = "Nope";
	$("tableAddCreate").click();
	await settle();
	assert.match($("adminMsg").textContent, /already exists/);
	$("tableAddName").value = "";
});

test("admin: the sessions view counts down the grace and ends it on demand", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: [] };
	fake.acks.adminSessions = { ok: true, sessions: [
		{ id: "a", name: "Ann", type: "player", table: "House Table", connected: true, graceLeftMs: null },
		{ id: "b", name: "Bob", type: "player", table: "High Table", connected: false, graceLeftMs: 95000 },
		{ id: "c", name: "Cat", type: "spectator", table: "House Table", connected: false, graceLeftMs: 30000 }
	] };
	fake.acks.adminEndSession = payload => payload.playerId === "b" ?
		{ ok: true, name: "Bob" } :
		{ ok: true, dropped: true, name: "Cat" };
	fake.acks.adminKick = { ok: true, name: "Ann" };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.sessionRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(0, 5), [ "●", "Ann", "player", "House Table", "—" ]);
	assert.deepEqual(cells(rows[1]).slice(0, 5), [ "○", "Bob", "player", "High Table", "1:35" ]);
	assert.deepEqual(cells(rows[2]).slice(0, 5), [ "○", "Cat", "spectator", "House Table", "0:30" ]);

	// the held seat offers its end-now; a live socket does not
	assert.equal(button(rows[0], "End now").hidden, true);
	assert.equal(button(rows[1], "End now").hidden, false);
	assert.equal(button(rows[2], "End now").hidden, false, "a lapsed spectator's session drops too");

	// the live session's row offers its kick; the held rows do not — the
	// roster's kick reaches the seated, this one the seatless watch too
	assert.equal(button(rows[0], "Kick").hidden, false);
	assert.equal(button(rows[1], "Kick").hidden, true);
	assert.equal(button(rows[2], "Kick").hidden, true);

	button(rows[0], "Kick").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminKick").payload, { playerId: "a" });
	assert.equal($("adminMsg").textContent, "Ann is kicked");

	button(rows[1], "End now").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminEndSession").payload, { playerId: "b" });
	assert.equal($("adminMsg").textContent, "Bob leaves the table");

	button(rows[2], "End now").click();
	await settle();
	let dropped = fake.sent.filter(x => x.msg === "adminEndSession").pop();
	assert.deepEqual(dropped.payload, { playerId: "c" });
	assert.equal($("adminMsg").textContent, "Cat's session dropped");

	// the next refresh re-renders from the server's word: Bob reconnected,
	// the lapsed sessions are gone
	fake.acks.adminSessions = { ok: true, sessions: [
		{ id: "b", name: "Bob", type: "player", table: "High Table", connected: true, graceLeftMs: null }
	] };
	button(rows[1], "End now").click(); // any action refreshes the views
	await settle();
	assert.equal(h.sessionRows().length, 1, "the reconnected view replaces the held ones");
	assert.equal(h.sessionRows()[0].querySelectorAll("td")[4].textContent, "—");
	assert.equal(button(h.sessionRows()[0], "End now").hidden, true);
	assert.equal(button(h.sessionRows()[0], "Kick").hidden, false, "the reconnected session offers its kick");
});

test("admin: the toolbar announces and signs out", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminBroadcast = { ok: true };
	fake.acks.adminLogout = { ok: true };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();
	assert.equal(h.rows().length, 2);

	// an empty announcement never leaves the page
	$("broadcastInput").value = "   ";
	$("broadcastSend").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "adminBroadcast"), false);
	assert.match($("adminMsg").textContent, /nothing to announce/);

	// the announcement goes out trimmed, and the input clears
	$("broadcastInput").value = "  five more minutes  ";
	$("broadcastSend").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminBroadcast").payload, { text: "five more minutes" });
	assert.equal($("adminMsg").textContent, "Announced: five more minutes");
	assert.equal($("broadcastInput").value, "");

	// signing out: the server forgets the socket, the page returns to the gate
	$("signOut").click();
	await settle();
	let out = fake.sent.find(x => x.msg === "adminLogout");
	assert.ok(out, "adminLogout went out");
	assert.equal($("gate").hidden, false);
	assert.equal($("panel").hidden, true);
	assert.equal(h.session.getItem("adminPassword"), null, "the stored password is gone");
	assert.equal(h.rows().length, 0, "the views are cleared");
	assert.equal(h.tableRows().length, 0);
	assert.equal(h.sessionRows().length, 0);
	assert.equal(h.stackRows().length, 0);
	assert.equal(h.ledgerRows().length, 0);
});

test("admin: the toolbar's reset-all goes out and reports back", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminResetAll = { ok: true, chips: 1000, players: 2 };
	fake.acks.adminRoster = { ok: true, players: players };
	fake.acks.adminTables = { ok: true, tables: [] };
	fake.acks.adminSessions = { ok: true, sessions: [] };
	fake.acks.adminStacks = { ok: true, stacks: [] };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();
	fake.sent.length = 0;

	// the reset goes out, the message carries the ack's count, and the views
	// refresh behind it
	$("resetAll").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminResetAll").payload, {});
	assert.equal($("adminMsg").textContent, "Everyone is reset to 1000 chips");
	assert.ok(fake.sent.some(x => x.msg === "adminRoster"), "the views refresh after the reset");

	// a lost session returns to the gate
	fake.acks.adminResetAll = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	$("resetAll").click();
	await settle();
	assert.equal($("gate").hidden, false);
	assert.equal($("panel").hidden, true);
});

test("admin: the stacks browser lists, sets, deletes, and adds", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminStacks = { ok: true, stacks: [
		{ id: "a", chips: 1000, live: true, name: "Ann", table: "House Table" },
		{ id: "c", chips: 0, live: true, name: "Cy", table: "High Table" },
		{ id: "ghost1", chips: 40, live: false, name: null, table: null }
	] };
	fake.acks.adminSetStack = payload => payload.chips === 2500 ?
		{ ok: true, chips: 2500, live: true, name: "Ann" } :
		{ ok: true, chips: payload.chips, live: false };
	fake.acks.adminDeleteStack = { ok: true };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	// the rows: a live entry names its player and table, a ghost shows its bare id
	let rows = h.stackRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(0, 3), [ "Ann", "at House Table", "1000" ]);
	assert.deepEqual(cells(rows[1]).slice(0, 3), [ "Cy", "at High Table", "0" ]);
	assert.deepEqual(cells(rows[2]).slice(0, 3), [ "ghost1", "ghost", "40" ]);
	assert.equal(rows[2].querySelectorAll("td")[0].title, "ghost1", "the id rides on the title");

	// a row's Set validates before it leaves the page
	let input = rows[0].querySelector("input");
	input.value = "-5";
	button(rows[0], "Set").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "adminSetStack"), false);
	assert.match($("adminMsg").textContent, /whole number/);

	input.value = "2500";
	button(rows[0], "Set").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminSetStack").payload, { playerId: "a", chips: 2500 });
	assert.equal($("adminMsg").textContent, "Ann set to 2500 chips");
	assert.equal(input.value, "", "the input clears after a set");

	// the row's Delete names the entry in its message
	button(rows[2], "Delete").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminDeleteStack").payload, { playerId: "ghost1" });
	assert.equal($("adminMsg").textContent, "Cleared ghost1 from the stacks file");

	// the add line plants any id, trimmed, with its optional username; the
	// fields clear after a set
	$("stackAddId").value = "  newbie  ";
	$("stackAddName").value = "  Ned  ";
	$("stackAddChips").value = "300";
	$("stackAddSet").click();
	await settle();
	let add = fake.sent.filter(x => x.msg === "adminSetStack").pop();
	assert.deepEqual(add.payload, { playerId: "newbie", chips: 300, name: "Ned" });
	assert.equal($("adminMsg").textContent, "Ned set to 300 chips");
	assert.equal($("stackAddId").value, "");
	assert.equal($("stackAddName").value, "");
	assert.equal($("stackAddChips").value, "");

	// refusals: an empty id and junk chips never leave the line
	$("stackAddId").value = "   ";
	$("stackAddChips").value = "5";
	$("stackAddSet").click();
	await settle();
	assert.match($("adminMsg").textContent, /player id is required/);
	$("stackAddId").value = "x";
	$("stackAddChips").value = "1.5";
	$("stackAddSet").click();
	await settle();
	assert.match($("adminMsg").textContent, /whole number/);

	// a server push updates the rows in place, and a cleared entry's row drops
	fake.handlers.adminStacks([
		{ id: "a", chips: 2500, live: true, name: "Ann", table: "House Table" },
		{ id: "newbie", chips: 300, live: false, name: null, table: null }
	]);
	assert.equal(h.stackRows().length, 2, "the cleared entries' rows are gone");
	assert.equal(h.stackRows()[0].querySelectorAll("td")[2].textContent, "2500");
	assert.equal(h.stackRows()[1].querySelectorAll("td")[1].textContent, "ghost");

	// a lost session returns to the gate
	fake.acks.adminSetStack = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	rows = h.stackRows();
	rows[1].querySelector("input").value = "10";
	button(rows[1], "Set").click();
	await settle();
	assert.equal($("gate").hidden, false);
	assert.equal($("panel").hidden, true);
});

test("admin: the ledger lists the admin's chip changes, newest first", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminLedger = { ok: true, ledger: [
		{ at: 2000, playerId: "p1", name: "Bob", from: 1000, to: 700 },
		{ at: 1000, playerId: "p0", name: "Ann", from: 1000, to: 2500 },
		{ at: 500, playerId: "ghost", name: null, from: null, to: 40 }
	] };

	// signing in refreshes every view — the ledger renders with the panel
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.ledgerRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(1), [ "Bob", "1000 → 700", "-300" ]);
	assert.deepEqual(cells(rows[1]).slice(1), [ "Ann", "1000 → 2500", "+1500" ]);
	assert.deepEqual(cells(rows[2]).slice(1), [ "ghost", "— → 40", "new" ], "a plant's from is no stack at all");

	// the when cell reads as a local time and carries the raw stamp, and the
	// id rides the name's title — the delta colours the walk
	assert.equal(cells(rows[0])[0], new Date(2000).toLocaleString());
	assert.equal(rows[0].querySelectorAll("td")[0].title, new Date(2000).toISOString());
	assert.equal(rows[0].querySelectorAll("td")[1].title, "p1");
	assert.equal(rows[0].querySelectorAll("td")[3].className, "ledgerDown");
	assert.equal(rows[1].querySelectorAll("td")[3].className, "ledgerUp");
	assert.equal(rows[2].querySelectorAll("td")[3].className, "", "the plant's delta carries no colour");

	// a server push replaces the view wholesale
	fake.handlers.adminLedger([
		{ at: 3000, playerId: "p0", name: "Ann", from: 2500, to: 2500 }
	]);
	assert.equal(h.ledgerRows().length, 1);
	assert.deepEqual(cells(h.ledgerRows()[0]).slice(1), [ "Ann", "2500 → 2500", "0" ]);
	assert.equal(h.ledgerRows()[0].querySelectorAll("td")[3].className, "", "no walk, no colour");
});