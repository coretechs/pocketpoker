// test/admin.test.js — the admin back-office page under jsdom.
//
// The page's socket is a fake that records emitted intents and answers acks
// from a per-test script; the DOM comes from the real html/admin.html, and
// admin.js is re-imported fresh per test. Covers the gate, the roster, the
// tables panel, the sessions view, the bank, the ledger, and the toolbar.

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
		bankRows: () => [ ...dom.window.document.querySelectorAll("#bankBody tr") ],
		ledgerRows: () => [ ...dom.window.document.querySelectorAll("#ledgerBody tr") ],
		historyRows: () => [ ...dom.window.document.querySelectorAll("#historyBody tr") ]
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

test("admin: the gate signs in, the roster renders, and the bank edit and sits go out", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = payload => payload.password === "s3cret" ?
		{ ok: true, players: players } :
		{ ok: false, code: "bad-password", message: "wrong password" };
	fake.acks.adminRoster = { ok: true, players: players };
	fake.acks.adminBank = { ok: true, bank: [
		{ id: "a", name: "Ann", balance: 1000 },
		{ id: "b", name: "Bob", balance: 500 }
	] };
	fake.acks.adminSetBalance = payload => payload.balance === 2500 ?
		{ ok: true, balance: 2500 } :
		{ ok: false, code: "bad-payload", message: "bad balance" };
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
	assert.equal(rows[0].querySelector("input"), null, "the roster carries no chip surface — the bank's rows own the edit");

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

	// the bad input never leaves the page — the edit rides the bank's rows,
	// the roster carrying no chip surface at all
	let bankRow = h.bankRows()[0];
	let input = bankRow.querySelector("input");
	input.value = "-5";
	button(bankRow, "Set").click();
	await settle();
	assert.equal(fake.sent.some(x => x.msg === "adminSetBalance"), false);
	assert.match($("adminMsg").textContent, /whole number/);

	// the bank edit: type a balance, press Set
	input.value = "2500";
	button(bankRow, "Set").click();
	await settle();

	let set = fake.sent.find(x => x.msg === "adminSetBalance");
	assert.deepEqual(set.payload, { playerId: "a", balance: 2500 });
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

test("admin: the lobby browser's row reads as the browser it is", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	// the browser's row: table and status "lobby" (the status column's
	// fallback renders it as-is), the chips the bank's balance — and the
	// seat-side actions all hide: Sit out and Kick act on a seat or a
	// session, and the lobby browser holds neither
	fake.handlers.adminRoster([ players[0], { id: "w", name: "Wendy", table: "lobby", status: "lobby", chips: 1000, wager: null, total: null, away: null, connected: true } ]);
	let browser = h.rows()[1];
	assert.deepEqual(cells(browser).slice(0, 6), [ "●", "Wendy", "lobby", "lobby", "1000", "" ]);
	assert.equal(button(browser, "Sit out").hidden, true);
	assert.equal(button(browser, "Kick").hidden, true);

	// the browser takes a seat: the same row turns into the seat's, actions
	// and all — the row is keyed on the id, so the transition is in place
	fake.handlers.adminRoster([ players[0], { id: "w", name: "Wendy", table: "House Table", status: "waiting", chips: 1000, wager: 0, total: 0, away: false, connected: true } ]);
	browser = h.rows()[1];
	assert.equal(button(browser, "Sit out").hidden, false);
	assert.equal(button(browser, "Kick").hidden, false);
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
	fake.acks.adminBank = { ok: true, bank: [ { id: "a", name: "Ann", balance: 1000 } ] };
	fake.acks.adminSetBalance = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	h2.$("adminPassword").value = "s3cret";
	h2.$("adminLogin").click();
	await settle();
	assert.equal(h2.$("gate").hidden, true);
	assert.equal(h2.rows().length, 2, "the roster came with the login ack");

	h2.bankRows()[0].querySelector("input").value = "10";
	button(h2.bankRows()[0], "Set").click();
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
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true },
		{ name: "Ghost Table", players: 0, status: "waiting", sb: 5, bb: 10, escalation: null, locked: false, home: false, default: false },
		{ name: "Busy Table", players: 1, status: "inhand", sb: 10, bb: 25, escalation: null, locked: false, home: false, default: true }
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
	// close wants an empty table the file never seeded, the home row's close
	// and delete are dead whatever it holds (the server refuses both with
	// `home`), and the file's tables refuse the close and the delete alike
	// with their own word (`default`) — only the create line's tables go
	assert.equal(button(rows[0], "Start").disabled, false);
	assert.equal(button(rows[0], "Close").disabled, true);
	assert.match(button(rows[0], "Close").title, /permanent/);
	assert.equal(button(rows[0], "Delete").disabled, true);
	assert.match(button(rows[0], "Delete").title, /permanent/);
	assert.equal(button(rows[1], "Start").disabled, true);
	assert.equal(button(rows[1], "Close").disabled, false);
	assert.equal(button(rows[1], "Delete").disabled, false, "a non-default empty table closes and deletes");
	assert.equal(button(rows[2], "Start").disabled, true);
	assert.equal(button(rows[2], "Close").disabled, true);
	assert.match(button(rows[2], "Close").title, /next boot/, "a default table never closes");
	assert.equal(button(rows[2], "Delete").disabled, true, "and never deletes");
	assert.match(button(rows[2], "Delete").title, /next boot/);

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
		{ name: "House Table", players: 1, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true },
		{ name: "Busy Table", players: 1, status: "inhand", sb: 10, bb: 25, escalation: null, locked: false, home: false, default: false }
	]);
	assert.equal(h.tableRows().length, 2, "the closed table's row is gone");
	assert.equal(h.tableRows()[0].querySelectorAll("td")[2].textContent, "1");
	assert.equal(button(h.tableRows()[0], "Start").disabled, true, "one player cannot start");
});

test("admin: the tables panel creates tables and deletes them seated or not", async () => {
	let h = await harness();
	let $ = h.$;

	let tables = [
		{ name: "Esc Table", players: 1, status: "waiting", sb: 20, bb: 40, locked: true, home: false, default: false,
			escalation: { unit: "rounds", every: 2, levels: [ [10, 25], [20, 40], [30, 60] ], level: 1, next: { sb: 30, bb: 60, at: null, hand: 5 } } },
		{ name: "House Table", players: 2, status: "waiting", sb: 10, bb: 25, escalation: null, locked: false, home: true, default: true }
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
	assert.equal(h.bankRows().length, 0);
	assert.equal(h.ledgerRows().length, 0);
	assert.equal(h.historyRows().length, 0);
	assert.equal($("handViewer").hidden, true, "the open viewer closes with the views");
});

test("admin: the bank view lists every account's balance and carries the chip edit", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminBank = { ok: true, bank: [
		{ id: "p0", name: "Ann", balance: 0 },
		{ id: "p1", name: "Bob", balance: 1250 },
		{ id: "x9", name: null, balance: 1000 }
	] };
	fake.acks.adminSetBalance = payload => ({ ok: true, balance: payload.balance });

	// signing in refreshes every view — the bank renders with the panel
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.bankRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(0, 2), [ "Ann", "0" ]);
	assert.deepEqual(cells(rows[1]).slice(0, 2), [ "Bob", "1250" ]);
	assert.deepEqual(cells(rows[2]).slice(0, 2), [ "x9", "1000" ], "a nameless entry reads by its id");
	assert.equal(button(rows[0], "Set").textContent, "Set", "every row carries the balance's Set");

	// the id rides the name's title — the bank's own key, opaque
	assert.equal(rows[0].querySelectorAll("td")[0].title, "p0");
	assert.equal(rows[2].querySelectorAll("td")[0].title, "x9");

	// the edit goes out for the row's account, and the row updates in place:
	// the re-poll's view lands under the admin's typed value, not over it
	fake.acks.adminBank = { ok: true, bank: [
		{ id: "p0", name: "Ann", balance: 2500 },
		{ id: "p1", name: "Bob", balance: 1250 },
		{ id: "x9", name: null, balance: 1000 }
	] };
	rows[0].querySelector("input").value = "2500";
	button(rows[0], "Set").click();
	await settle();
	let set = fake.sent.find(x => x.msg === "adminSetBalance");
	assert.deepEqual(set.payload, { playerId: "p0", balance: 2500 });
	assert.equal($("adminMsg").textContent, "Ann set to 2500 chips");
	rows = h.bankRows();
	assert.equal(rows.length, 3, "the keyed rows survive the refresh");
	assert.equal(rows[0].querySelectorAll("td")[1].textContent, "2500", "the set row reads its new balance");
	assert.equal(rows[0].querySelector("input").value, "", "the input clears after a set");

	// the next refresh replaces the view wholesale: a departing account's row
	// drops with the account — any action re-polls, the sit-out standing in here
	fake.acks.adminBank = { ok: true, bank: [ { id: "p1", name: "Bob", balance: 200 } ] };
	fake.acks.adminSitOut = { ok: true, name: "Ann" };
	button(h.rows()[0], "Sit out").click();
	await settle();
	assert.equal(h.bankRows().length, 1, "the departed account's row is gone");
	assert.deepEqual(cells(h.bankRows()[0]).slice(0, 2), [ "Bob", "200" ]);
});

test("admin: the toolbar's reset-all goes out and reports back", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminResetAll = { ok: true, chips: 1000, players: 2 };
	fake.acks.adminRoster = { ok: true, players: players };
	fake.acks.adminTables = { ok: true, tables: [] };
	fake.acks.adminSessions = { ok: true, sessions: [] };
	fake.acks.adminLedger = { ok: true, ledger: [] };

	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();
	fake.sent.length = 0;

	// the reset goes out, the message carries the ack's count, and the views
	// refresh behind it — the stacks browser is gone, nothing asks for it
	$("resetAll").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminResetAll").payload, {});
	assert.equal($("adminMsg").textContent, "Everyone is reset to 1000 chips");
	assert.ok(fake.sent.some(x => x.msg === "adminRoster"), "the views refresh after the reset");
	assert.equal(fake.sent.some(x => x.msg === "adminStacks"), false, "no view asks for the stacks file");

	// a lost session returns to the gate
	fake.acks.adminResetAll = { ok: false, code: "not-admin", message: "this socket has not signed in" };
	$("resetAll").click();
	await settle();
	assert.equal($("gate").hidden, false);
	assert.equal($("panel").hidden, true);
});

test("admin: the ledger lists the admin's chip changes, newest first", async () => {
	let h = await harness();
	let $ = h.$;

	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminLedger = { ok: true, ledger: [
		{ at: 2000, playerId: "p1", table: "House Table", name: "Bob", from: 1000, to: 700 },
		{ at: 1000, playerId: "p0", table: "High Table", name: "Ann", from: 1000, to: 2500 },
		{ at: 500, playerId: "ghost", table: null, name: null, from: null, to: 40 }
	] };

	// signing in refreshes every view — the ledger renders with the panel
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.ledgerRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(cells(rows[0]).slice(1), [ "Bob", "House Table", "1000 → 700", "-300" ]);
	assert.deepEqual(cells(rows[1]).slice(1), [ "Ann", "High Table", "1000 → 2500", "+1500" ]);
	assert.deepEqual(cells(rows[2]).slice(1), [ "ghost", "—", "— → 40", "new" ], "a plant's from is no stack at all");

	// the when cell reads as a local time and carries the raw stamp, and the
	// id rides the name's title — the delta colours the walk
	assert.equal(cells(rows[0])[0], new Date(2000).toLocaleString());
	assert.equal(rows[0].querySelectorAll("td")[0].title, new Date(2000).toISOString());
	assert.equal(rows[0].querySelectorAll("td")[1].title, "p1");
	assert.equal(rows[0].querySelectorAll("td")[4].className, "ledgerDown");
	assert.equal(rows[1].querySelectorAll("td")[4].className, "ledgerUp");
	assert.equal(rows[2].querySelectorAll("td")[4].className, "", "the plant's delta carries no colour");

	// a server push replaces the view wholesale
	fake.handlers.adminLedger([
		{ at: 3000, playerId: "p0", table: "House Table", name: "Ann", from: 2500, to: 2500 }
	]);
	assert.equal(h.ledgerRows().length, 1);
	assert.deepEqual(cells(h.ledgerRows()[0]).slice(1), [ "Ann", "House Table", "2500 → 2500", "0" ]);
	assert.equal(h.ledgerRows()[0].querySelectorAll("td")[4].className, "", "no walk, no colour");
});

test("admin: the history section lists settled hands and the viewer steps them", async () => {
	let h = await harness();
	let $ = h.$;

	// one settled hand, trimmed for the wire
	fake.acks.adminLogin = { ok: true, players: players };
	fake.acks.adminHistory = { ok: true, hands: [
		{ at: 1000, table: "House Table", round: 1, seed: 777,
			players: [ "Ann", "Bob" ], board: [ "2C", "7D", "9H", "5S", "TH" ],
			winners: [ "Ann" ], rank: "Pair of A's", pots: [ 225 ] }
	] };

	// the viewer's fuel: the deal, a raise, the flop's call, and the settled
	// river — steps shaped like replaySteps' snapshots
	let seatRow = (id, name, chips, wager, hand, extra) => Object.assign(
		{ id: id, name: name, chips: chips, wager: wager, total: wager, folded: false, allIn: false, away: false, hand: hand }, extra);
	let flop = [ "2C", "7D", "9H" ], river = flop.concat([ "5S", "TH" ]);
	let steps = [
		{ event: null, stage: 1, over: false, byFold: false, board: [], pot: 0, turn: "b",
			players: [ seatRow("a", "Ann", 990, 10, [ "AH", "KD" ]), seatRow("b", "Bob", 975, 25, [ "QS", "8C" ]) ] },
		{ event: { type: "action", who: "b", action: "raise", to: 100, timedOut: false }, stage: 1, over: false, byFold: false, board: [], pot: 0, turn: "a",
			players: [ seatRow("a", "Ann", 990, 10, [ "AH", "KD" ]), seatRow("b", "Bob", 900, 100, [ "QS", "8C" ]) ] },
		{ event: { type: "action", who: "a", action: "call", to: null, timedOut: false }, stage: 2, over: false, byFold: false, board: flop, pot: 0, turn: "b",
			players: [ seatRow("a", "Ann", 900, 100, [ "AH", "KD" ]), seatRow("b", "Bob", 900, 100, [ "QS", "8C" ]) ] },
		{ event: { type: "action", who: "b", action: "call", to: null, timedOut: false }, stage: 4, over: true, byFold: false, board: river, pot: 225, turn: null,
			players: [ seatRow("a", "Ann", 900, 0, [ "AH", "KD" ]), seatRow("b", "Bob", 900, 0, [ "QS", "8C" ]) ] }
	];
	fake.acks.adminHistoryHand = { ok: true, at: 1000, table: "House Table", round: 1, sb: 10, bb: 25, button: 0,
		roster: [ { id: "a", name: "Ann" }, { id: "b", name: "Bob" } ], steps: steps,
		result: { round: 1, board: river, rank: "Pair of A's", pots: [ { amount: 225, winners: [ "Ann" ], shares: [ 225 ] } ], winners: [ "Ann" ] } };

	// signing in refreshes every view — the history renders with the panel
	$("adminPassword").value = "s3cret";
	$("adminLogin").click();
	await settle();

	let rows = h.historyRows();
	assert.equal(rows.length, 1);
	assert.deepEqual(cells(rows[0]).slice(0, 8), [
		new Date(1000).toLocaleString(), "House Table", "1", "Ann, Bob",
		"2C 7D 9H 5S TH", "Ann", "Pair of A's", "225"
	]);

	// the viewer opens on the deal's step
	let viewer = $("handViewer");
	assert.equal(viewer.hidden, true, "the viewer stays shut until View is pressed");
	button(rows[0], "View").click();
	await settle();
	assert.deepEqual(fake.sent.find(x => x.msg === "adminHistoryHand").payload, { table: "House Table", round: 1 });
	assert.equal(viewer.hidden, false);
	assert.equal(viewer.querySelector(".viewerStep").textContent, "Step 1 / 4");
	assert.equal(viewer.querySelector(".viewerStreet").textContent, "Preflop");
	assert.match(viewer.querySelector(".viewerEvent").textContent, /blinds 10\/25/, "the deal's step reads as the deal");
	assert.equal(viewer.querySelectorAll(".viewerBoard img").length, 0, "the deal's board is empty");
	assert.equal(viewer.querySelectorAll(".viewerPlayer").length, 2);
	assert.equal(viewer.querySelectorAll(".viewerHand img").length, 4, "both hole cards of both seats ride the deal");
	assert.equal(viewer.querySelector("#handPrev").disabled, true, "the deal is the first step");
	assert.match(viewer.querySelector(".viewerMeta").textContent, /Hand #1 — House Table — blinds 10\/25 — button Ann/);

	// the walk: next steps to the raise, and on to the settled river
	let next = () => { viewer.querySelector("#handNext").click(); };
	next();
	assert.equal(viewer.querySelector(".viewerStep").textContent, "Step 2 / 4");
	assert.equal(viewer.querySelector(".viewerEvent").textContent, "Bob raises to 100");
	assert.equal(viewer.querySelector("#handPrev").disabled, false);
	next();
	next();
	assert.equal(viewer.querySelector(".viewerStep").textContent, "Step 4 / 4");
	assert.equal(viewer.querySelector(".viewerStreet").textContent, "River");
	assert.equal(viewer.querySelector("#handNext").disabled, true, "the settled step is the last");
	assert.equal(viewer.querySelectorAll(".viewerBoard img").length, 5, "the full board rides the settled step");
	assert.match(viewer.querySelector(".viewerResult").textContent, /Pair of A's — Ann takes 225/);

	// prev walks back
	viewer.querySelector("#handPrev").click();
	assert.equal(viewer.querySelector(".viewerStep").textContent, "Step 3 / 4");
	assert.equal(viewer.querySelector(".viewerStreet").textContent, "Flop");
	assert.equal(viewer.querySelectorAll(".viewerBoard img").length, 3);

	// the close shuts the viewer; the list stands behind it
	viewer.querySelector("#handClose").click();
	assert.equal(viewer.hidden, true);
	assert.equal(h.historyRows().length, 1, "the list survives the viewer's close");
});