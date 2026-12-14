// client/admin.js — the admin back office: password gate, live roster with
// chip overrides, sits, and kicks, table management, the session view, the
// raw stacks file with its ledger of admin chip changes, and announcements.
//
// A standalone page beside the game client: it signs one socket in with the
// admin password, then renders four keyed tables — players, tables,
// sessions, stacks — and a ledger of every admin chip change, and lets the
// admin override a stack, sit a player out, kick one off the table, end a
// session, create a table with its blinds config or a join password,
// start, close, or delete one, edit the stacks file (a ghost's stack found
// and cleared, or a new one planted — with the username the file carries),
// announce to every table, and reset every player's history and balance
// back to the default buy-in.
// The views refresh on server pushes, after every action, and on a
// two-second poll — rows update in place so a number input never loses focus
// or the admin's typed value.

// how often the views re-poll while signed in, between server pushes. The
// export is also load-bearing: with no module syntax at all, Node parses a
// .js in this typeless package as CommonJS, and the ?v= cache-bust the jsdom
// tests re-import with would keep hitting one cached evaluation.
export const POLL_MS = 2000;

const DOM = {
	password: document.getElementById("adminPassword"),
	login: document.getElementById("adminLogin"),
	gateMsg: document.getElementById("gateMsg"),
	gate: document.getElementById("gate"),
	panel: document.getElementById("panel"),
	adminMsg: document.getElementById("adminMsg"),
	broadcastInput: document.getElementById("broadcastInput"),
	broadcastSend: document.getElementById("broadcastSend"),
	signOut: document.getElementById("signOut"),
	resetAll: document.getElementById("resetAll"),
	rosterBody: document.getElementById("rosterBody"),
	tablesBody: document.getElementById("tablesBody"),
	sessionsBody: document.getElementById("sessionsBody"),
	stacksBody: document.getElementById("stacksBody"),
	ledgerBody: document.getElementById("ledgerBody"),
	stackAddId: document.getElementById("stackAddId"),
	stackAddName: document.getElementById("stackAddName"),
	stackAddChips: document.getElementById("stackAddChips"),
	stackAddSet: document.getElementById("stackAddSet"),
	tableAddName: document.getElementById("tableAddName"),
	tableAddSb: document.getElementById("tableAddSb"),
	tableAddBb: document.getElementById("tableAddBb"),
	tableAddLevels: document.getElementById("tableAddLevels"),
	tableAddUnit: document.getElementById("tableAddUnit"),
	tableAddEvery: document.getElementById("tableAddEvery"),
	tableAddPw: document.getElementById("tableAddPw"),
	tableAddCreate: document.getElementById("tableAddCreate")
};

const STATUS_TEXT = { waiting: "waiting", inhand: "in hand", showdown: "showdown" };

const socket = io(window.location.origin, { autoConnect: true });

const rows = new Map();          // roster: player id → row element refs
const tableRows = new Map();     // tables: name → row element refs
const sessionRows = new Map();   // sessions: id → row element refs
const stackRows = new Map();     // stacks: player id → row element refs

socket.on("connect", () => {
	// a stored password re-signs the fresh socket automatically
	let pw = sessionStorage.getItem("adminPassword");
	if(pw) signIn(pw);
});

// the server version this page first saw; a hello carrying a different one
// means the server restarted underneath it — new CSS/JS is out there, and
// the page wears the old build until it reloads (the stored password
// re-signs the fresh socket on the new page's connect)
let serverVersion = null;
socket.on("hello", ({ version }) => {
	if(serverVersion !== null && version !== serverVersion) location.reload();
	else serverVersion = version;
});

socket.on("disconnect", () => {
	// the server forgot this socket on the way out; the next connect re-signs
	DOM.adminMsg.textContent = "⚠ disconnected";
});

socket.on("adminRoster", players => renderRoster(players));
socket.on("adminTables", tables => renderTables(tables));
socket.on("adminStacks", stacks => renderStacks(stacks));
socket.on("adminLedger", ledger => renderLedger(ledger));

// no "error" listener: every admin failure rides its ack, which report()
// and the set/delete handlers log — an event channel beside it doubled
// every failure on the page

function emit (msg, payload) {
	return new Promise(resolve => socket.emit(msg, payload, ack => resolve(ack)));
}

function fail (message) {
	// errors land wherever the reader is: the gate while signing in, the
	// panel once signed in
	(DOM.panel.hidden ? DOM.gateMsg : DOM.adminMsg).textContent = "⚠ " + message;
}

// an action's ack: ok → message, not-admin → the gate, anything else → a line
function report (ack, okText) {
	if(ack && ack.ok) {
		DOM.adminMsg.textContent = okText;
		return true;
	}
	if(ack && ack.code === "not-admin") showGate();
	else fail(ack && ack.message);
	return false;
}

async function signIn (pw) {
	let ack = await emit("adminLogin", { password: pw });
	if(ack && ack.ok) {
		sessionStorage.setItem("adminPassword", pw);
		DOM.gate.hidden = true;
		DOM.panel.hidden = false;
		DOM.gateMsg.textContent = "";
		DOM.adminMsg.textContent = "";
		renderRoster(ack.players || []);
		refresh();
	}
	else {
		sessionStorage.removeItem("adminPassword");
		fail(ack && ack.message);
	}
}

// every view re-polls: pushes cover the roster, the registry, the stacks
// file, and the ledger, but the sessions and the game's own chip movements
// land within a poll
async function refresh () {
	let [ roster, tables, sessions, stacks, ledger ] = await Promise.all([
		emit("adminRoster", {}),
		emit("adminTables", {}),
		emit("adminSessions", {}),
		emit("adminStacks", {}),
		emit("adminLedger", {})
	]);
	// render only what came back: a missing field is no news, not an empty view
	if(roster && roster.ok && roster.players) renderRoster(roster.players);
	if(tables && tables.ok && tables.tables) renderTables(tables.tables);
	if(sessions && sessions.ok && sessions.sessions) renderSessions(sessions.sessions);
	if(stacks && stacks.ok && stacks.stacks) renderStacks(stacks.stacks);
	if(ledger && ledger.ok && ledger.ledger) renderLedger(ledger.ledger);
	if([ roster, tables, sessions, stacks, ledger ].some(a => a && a.code === "not-admin")) showGate();
}

function showGate () {
	DOM.gate.hidden = false;
	DOM.panel.hidden = true;
	DOM.gateMsg.textContent = "⚠ session lost — sign in again";
}

function clearViews () {
	rows.clear();
	tableRows.clear();
	sessionRows.clear();
	stackRows.clear();
	DOM.rosterBody.innerHTML = "";
	DOM.tablesBody.innerHTML = "";
	DOM.sessionsBody.innerHTML = "";
	DOM.stacksBody.innerHTML = "";
	DOM.ledgerBody.innerHTML = "";
	DOM.adminMsg.innerHTML = "&nbsp;";
	DOM.broadcastInput.value = "";
	DOM.stackAddId.value = "";
	DOM.stackAddName.value = "";
	DOM.stackAddChips.value = "";
	DOM.tableAddName.value = "";
	DOM.tableAddSb.value = "";
	DOM.tableAddBb.value = "";
	DOM.tableAddLevels.value = "";
	DOM.tableAddUnit.value = "";
	DOM.tableAddEvery.value = "";
	DOM.tableAddPw.value = "";
}

function signOut () {
	emit("adminLogout", {}).then(ack => {
		if(ack && ack.ok) {
			sessionStorage.removeItem("adminPassword");
			clearViews();
			DOM.gate.hidden = false;
			DOM.panel.hidden = true;
			DOM.gateMsg.textContent = "";
		}
		else if(ack && ack.code === "not-admin") showGate();
	});
}

// ---- the roster: players, chip overrides, sits, and kicks ----

function setChips (id, value) {
	emit("adminSetChips", { playerId: id, chips: value }).then(ack => {
		if(ack && ack.ok) {
			let row = rows.get(id);
			DOM.adminMsg.textContent = (row ? row.name.textContent : id) + " set to " + ack.chips + " chips";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

function sitOut (id) {
	emit("adminSitOut", { playerId: id }).then(ack => {
		if(ack && ack.ok) {
			DOM.adminMsg.textContent = ack.name + " sits out";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

// the kick: the player goes now — the stack cashes out, the session ends,
// and the window steps back to the lobby. The roster's rows and the live
// sessions both ride it
function kickPlayer (id) {
	emit("adminKick", { playerId: id }).then(ack => {
		if(ack && ack.ok) {
			DOM.adminMsg.textContent = ack.name + " is kicked";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

// the sessions view's End now: the held session's grace ends — a held seat
// frees, a lapsed session drops
function endSession (id) {
	emit("adminEndSession", { playerId: id }).then(ack => {
		if(ack && ack.ok) {
			DOM.adminMsg.textContent = ack.dropped ? ack.name + "'s session dropped" : ack.name + " leaves the table";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

function buildRow () {
	let tr = document.createElement("tr"),
		dot = document.createElement("td"),
		name = document.createElement("td"),
		table = document.createElement("td"),
		status = document.createElement("td"),
		chips = document.createElement("td"),
		bet = document.createElement("td"),
		inputCell = document.createElement("td"),
		buttonCell = document.createElement("td");

	chips.className = "rosterChips";
	bet.className = "rosterBet";

	let input = document.createElement("input");
	input.type = "number";
	input.min = "0";
	input.step = "1";
	input.title = "New chip count (whole chips, 0 or more)";

	let set = document.createElement("button");
	set.textContent = "Set";
	set.onclick = () => {
		let value = Number(input.value);
		if(input.value === "" || !Number.isInteger(value) || value < 0) {
			DOM.adminMsg.textContent = "⚠ enter a whole number of chips, 0 or more";
			return;
		}
		setChips(tr.dataset.playerId, value);
		input.value = "";
	};

	let sit = document.createElement("button");
	sit.textContent = "Sit out";
	sit.title = "Sit the player out — the seat and chips stay, the rounds skip them";
	sit.onclick = () => sitOut(tr.dataset.playerId);

	let kick = document.createElement("button");
	kick.textContent = "Kick";
	kick.title = "Kick the player off the table — the stack cashes out, the session ends, and their window steps back to the lobby";
	kick.onclick = () => kickPlayer(tr.dataset.playerId);

	input.onkeydown = e => { if(e.key === "Enter") set.click(); };

	buttonCell.classList.add("actions");
	buttonCell.append(set, sit, kick);
	inputCell.append(input);
	tr.append(dot, name, table, status, chips, bet, inputCell, buttonCell);

	return { tr: tr, dot: dot, name: name, table: table, status: status, chips: chips, bet: bet, input: input, sit: sit, kick: kick };
}

function renderRoster (players) {
	let seen = new Set();

	for(let p of players) {
		seen.add(p.id);

		let row = rows.get(p.id);
		if(!row) {
			row = buildRow();
			row.tr.dataset.playerId = p.id;
			rows.set(p.id, row);
			DOM.rosterBody.append(row.tr);
		}

		// update in place: the number inputs keep focus and their typed values
		row.tr.className = "";
		row.dot.textContent = p.connected ? "●" : "○";
		row.dot.className = p.connected ? "on" : "off";
		row.dot.title = p.connected ? "connected" : "disconnected";
		row.name.textContent = p.name;
		row.table.textContent = p.table;
		row.status.textContent = STATUS_TEXT[p.status] || p.status;
		row.chips.textContent = p.chips;
		row.bet.textContent = p.wager ? "bet " + p.wager : "";
		// a player already sitting out holds nothing to sit out
		row.sit.hidden = !!p.away;
	}

	for(let [ id, row ] of rows) {
		if(!seen.has(id)) {
			row.tr.remove();
			rows.delete(id);
		}
	}
}

// ---- the tables: registry, force-start, close, create, delete ----

function createTable () {
	let name = DOM.tableAddName.value.trim(),
		levels = DOM.tableAddLevels.value.trim(),
		unit = DOM.tableAddUnit.value,
		payload = { name: name };

	if(!name) {
		DOM.adminMsg.textContent = "⚠ the table name is required";
		return;
	}

	// a levels schedule carries its own opening pair; bare blinds are the
	// no-schedule path and are sent as given (the server defaults them)
	if(levels) payload.levels = levels;
	else {
		let sb = DOM.tableAddSb.value.trim(),
			bb = DOM.tableAddBb.value.trim();
		for(let [ key, raw ] of [ [ "smallBlind", sb ], [ "bigBlind", bb ] ]) {
			if(!raw) continue;
			let value = Number(raw);
			if(!Number.isFinite(value) || value <= 0) {
				DOM.adminMsg.textContent = "⚠ the blinds must be positive numbers";
				return;
			}
			payload[key] = value;
		}
	}

	// a trigger needs the schedule it climbs (the server says so too)
	if(unit) {
		let raw = DOM.tableAddEvery.value.trim(),
			every = raw === "" ? 1 : Number(raw);
		if(!Number.isFinite(every) || every <= 0 || (unit === "rounds" && !Number.isInteger(every))) {
			DOM.adminMsg.textContent = "⚠ every must be a positive number" + (unit === "rounds" ? " of whole rounds" : "");
			return;
		}
		payload.escalation = { unit: unit, every: every };
	}

	// a password locks the table: fresh joins (seated or watching) must give
	// it, and the lobby's row shows the padlock. The field left empty keeps
	// the table open — the server refuses an empty one
	let pw = DOM.tableAddPw.value.trim();
	if(pw) payload.password = pw;

	emit("adminCreateTable", payload).then(ack => {
		if(report(ack, "Created " + name)) {
			DOM.tableAddName.value = "";
			DOM.tableAddSb.value = "";
			DOM.tableAddBb.value = "";
			DOM.tableAddLevels.value = "";
			DOM.tableAddUnit.value = "";
			DOM.tableAddEvery.value = "";
			DOM.tableAddPw.value = "";
			refresh();
		}
	});
}

function buildTableRow () {
	let tr = document.createElement("tr"),
		name = document.createElement("td"),
		status = document.createElement("td"),
		players = document.createElement("td"),
		blinds = document.createElement("td"),
		buttonCell = document.createElement("td");

	let start = document.createElement("button");
	start.textContent = "Start";
	start.onclick = () => doTableAction("adminStartTable", tr.dataset.name, "Starting " + tr.dataset.name);

	let close = document.createElement("button");
	close.textContent = "Close";
	close.onclick = () => doTableAction("adminCloseTable", tr.dataset.name, "Closed " + tr.dataset.name);

	let del = document.createElement("button");
	del.textContent = "Delete";
	del.onclick = () => doTableAction("adminDeleteTable", tr.dataset.name, "Deleted " + tr.dataset.name);

	buttonCell.classList.add("actions");
	buttonCell.append(start, close, del);
	tr.append(name, status, players, blinds, buttonCell);

	return { tr: tr, name: name, status: status, players: players, blinds: blinds, start: start, close: close, del: del };
}

function doTableAction (msg, name, okText) {
	emit(msg, { name: name }).then(ack => {
		if(report(ack, okText)) refresh();
	});
}

function renderTables (tables) {
	let seen = new Set();

	for(let t of tables) {
		seen.add(t.name);

		let row = tableRows.get(t.name);
		if(!row) {
			row = buildTableRow();
			row.tr.dataset.name = t.name;
			tableRows.set(t.name, row);
			DOM.tablesBody.append(row.tr);
		}

		// the locked table's padlock rides the name: its registry row carries
		// the flag, never the password itself
		row.name.textContent = (t.locked ? "🔒 " : "") + t.name;
		row.name.title = t.locked ? "Password protected — joining asks for the password" : "";
		row.status.textContent = STATUS_TEXT[t.status] || t.status;
		row.players.textContent = t.players;
		// an escalating table shows where in its schedule it stands; the
		// schedule itself rides the cell's title
		row.blinds.textContent = t.sb + "/" + t.bb;
		if(t.escalation) {
			row.blinds.textContent += " (" + (t.escalation.level + 1) + "/" + t.escalation.levels.length + ")";
			row.blinds.title = "Escalates every " + t.escalation.every + " " + t.escalation.unit + ": " +
				t.escalation.levels.map(p => p[0] + "/" + p[1]).join(", ");
		}
		else row.blinds.title = "";
		// the server re-validates; these are the same gates it applies. The
		// home table is permanent: the server refuses its close and delete,
		// and the buttons stop where the gate stops
		row.start.disabled = !(t.status === "waiting" && t.players >= 2);
		row.start.title = "Start a hand now — no dealer needed";
		row.close.disabled = t.players !== 0 || !!t.home;
		row.close.title = t.home ? "The home table is permanent" : "Close the table — it must hold no players";
		row.del.disabled = !!t.home;
		row.del.title = t.home ? "The home table is permanent" :
			"Delete the table even with players seated — their stacks settle to the file and their windows step back to the lobby";
	}

	for(let [ name, row ] of tableRows) {
		if(!seen.has(name)) {
			row.tr.remove();
			tableRows.delete(name);
		}
	}
}

// ---- the sessions: who is bound where, and the grace countdown ----

// the held column: m:ss, rounded up to the second
function formatHeld (ms) {
	let total = Math.ceil(ms / 1000);
	return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function buildSessionRow () {
	let tr = document.createElement("tr"),
		dot = document.createElement("td"),
		name = document.createElement("td"),
		type = document.createElement("td"),
		table = document.createElement("td"),
		held = document.createElement("td"),
		buttonCell = document.createElement("td");

	held.className = "sessionHeld";

	let endNow = document.createElement("button");
	endNow.textContent = "End now";
	endNow.title = "End the session's grace now — a held seat frees, a lapsed session drops";
	endNow.onclick = () => endSession(tr.dataset.sessionId);

	let kick = document.createElement("button");
	kick.textContent = "Kick";
	kick.title = "Kick the player off the table now — the stack cashes out, the session ends, and their window steps back to the lobby";
	kick.onclick = () => kickPlayer(tr.dataset.sessionId);

	buttonCell.classList.add("actions");
	buttonCell.append(endNow, kick);
	tr.append(dot, name, type, table, held, buttonCell);

	return { tr: tr, dot: dot, name: name, type: type, table: table, held: held, endNow: endNow, kick: kick };
}

function renderSessions (sessions) {
	let seen = new Set();

	for(let s of sessions) {
		seen.add(s.id);

		let row = sessionRows.get(s.id);
		if(!row) {
			row = buildSessionRow();
			row.tr.dataset.sessionId = s.id;
			sessionRows.set(s.id, row);
			DOM.sessionsBody.append(row.tr);
		}

		row.dot.textContent = s.connected ? "●" : "○";
		row.dot.className = s.connected ? "on" : "off";
		row.dot.title = s.connected ? "connected" : "disconnected";
		row.name.textContent = s.name;
		row.type.textContent = s.type;
		row.table.textContent = s.table;
		row.held.textContent = s.graceLeftMs === null ? "—" : formatHeld(s.graceLeftMs);
		// the buttons earn their place by the session's state: a held seat
		// frees (End now), a lapsed spectator's session drops, and a live
		// socket is the roster's Kick's job — the same kick a seatless watch
		// takes, the seat standing or not
		row.endNow.hidden = s.connected || s.graceLeftMs === null;
		row.kick.hidden = !s.connected;
	}

	for(let [ id, row ] of sessionRows) {
		if(!seen.has(id)) {
			row.tr.remove();
			sessionRows.delete(id);
		}
	}
}

// ---- the stacks file: the persisted map itself, ghosts included ----

function setStack (id, value) {
	emit("adminSetStack", { playerId: id, chips: value }).then(ack => {
		if(ack && ack.ok) {
			DOM.adminMsg.textContent = (ack.name || id) + " set to " + ack.chips + " chips";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

function deleteStack (id, label) {
	emit("adminDeleteStack", { playerId: id }).then(ack => {
		if(ack && ack.ok) {
			DOM.adminMsg.textContent = "Cleared " + label + " from the stacks file";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

function buildStackRow () {
	let tr = document.createElement("tr"),
		name = document.createElement("td"),
		status = document.createElement("td"),
		chips = document.createElement("td"),
		inputCell = document.createElement("td"),
		buttonCell = document.createElement("td");

	chips.className = "stackChips";

	let input = document.createElement("input");
	input.type = "number";
	input.min = "0";
	input.step = "1";
	input.title = "New chip count (whole chips, 0 or more)";

	let set = document.createElement("button");
	set.textContent = "Set";
	set.onclick = () => {
		let value = Number(input.value);
		if(input.value === "" || !Number.isInteger(value) || value < 0) {
			DOM.adminMsg.textContent = "⚠ enter a whole number of chips, 0 or more";
			return;
		}
		setStack(tr.dataset.playerId, value);
		input.value = "";
	};

	let del = document.createElement("button");
	del.textContent = "Delete";
	del.title = "Remove the entry from the stacks file — a live player's stack returns at the next settle";
	del.onclick = () => deleteStack(tr.dataset.playerId, tr.dataset.label || tr.dataset.playerId);

	input.onkeydown = e => { if(e.key === "Enter") set.click(); };

	buttonCell.classList.add("actions");
	buttonCell.append(set, del);
	inputCell.append(input);
	tr.append(name, status, chips, inputCell, buttonCell);

	return { tr: tr, name: name, status: status, chips: chips, input: input };
}

function renderStacks (stacks) {
	let seen = new Set();

	for(let e of stacks) {
		seen.add(e.id);

		let row = stackRows.get(e.id);
		if(!row) {
			row = buildStackRow();
			row.tr.dataset.playerId = e.id;
			stackRows.set(e.id, row);
			DOM.stacksBody.append(row.tr);
		}

		// update in place: the number inputs keep focus and their typed values
		row.tr.dataset.label = e.name || e.id;
		row.name.textContent = e.name || e.id;
		row.name.title = e.id;
		row.status.textContent = e.live ? "at " + e.table : "ghost";
		row.chips.textContent = e.chips;
	}

	for(let [ id, row ] of stackRows) {
		if(!seen.has(id)) {
			row.tr.remove();
			stackRows.delete(id);
		}
	}
}

// the ledger: every admin chip change, newest first, one row each. Nothing
// here holds focus or a typed value, so the body rebuilds wholesale instead
// of carrying keyed rows.
function renderLedger (entries) {
	DOM.ledgerBody.innerHTML = "";

	for(let e of entries) {
		let tr = document.createElement("tr"),
			when = document.createElement("td"),
			who = document.createElement("td"),
			change = document.createElement("td"),
			deltaCell = document.createElement("td");

		let stamp = new Date(e.at);
		when.textContent = stamp.toLocaleString();
		when.title = stamp.toISOString();

		who.textContent = e.name || e.playerId;
		who.title = e.playerId;

		// a plant (no prior entry) reads "—"; the delta colours the walk
		let delta = e.from === null ? null : e.to - e.from;
		change.textContent = (e.from === null ? "—" : String(e.from)) + " → " + e.to;
		deltaCell.textContent = delta === null ? "new" : delta > 0 ? "+" + delta : String(delta);
		if(delta !== null && delta !== 0) deltaCell.className = delta > 0 ? "ledgerUp" : "ledgerDown";

		tr.append(when, who, change, deltaCell);
		DOM.ledgerBody.append(tr);
	}
}

// the section's add line: any id, new or existing — the same adminSetStack
// the rows use, so a ghost's stack is planted or replaced from here too.
// The optional name is the username the file carries for the id.
DOM.stackAddSet.onclick = () => {
	let id = DOM.stackAddId.value.trim(),
		name = DOM.stackAddName.value.trim(),
		raw = DOM.stackAddChips.value,
		value = Number(raw);
	if(!id) {
		DOM.adminMsg.textContent = "⚠ the player id is required";
		return;
	}
	if(raw === "" || !Number.isInteger(value) || value < 0) {
		DOM.adminMsg.textContent = "⚠ enter a whole number of chips, 0 or more";
		return;
	}
	emit("adminSetStack", { playerId: id, chips: value, name: name }).then(ack => {
		if(report(ack, (ack.name || name || id) + " set to " + value + " chips")) {
			DOM.stackAddId.value = "";
			DOM.stackAddName.value = "";
			DOM.stackAddChips.value = "";
		}
	});
};
DOM.stackAddName.onkeydown = e => { if(e.key === "Enter") DOM.stackAddSet.click(); };
DOM.stackAddChips.onkeydown = e => { if(e.key === "Enter") DOM.stackAddSet.click(); };

// the tables section's create line: name, blinds, schedule, trigger, password
// — Enter in any text field creates
DOM.tableAddCreate.onclick = () => createTable();
for(let input of [ DOM.tableAddName, DOM.tableAddSb, DOM.tableAddBb, DOM.tableAddLevels, DOM.tableAddEvery, DOM.tableAddPw ]) {
	input.onkeydown = e => { if(e.key === "Enter") createTable(); };
}

// ---- the toolbar: announcement, reset-all, sign-out ----

DOM.broadcastSend.onclick = () => {
	let text = DOM.broadcastInput.value.trim();
	if(!text) {
		DOM.adminMsg.textContent = "⚠ nothing to announce";
		return;
	}
	emit("adminBroadcast", { text: text }).then(ack => {
		if(report(ack, "Announced: " + text)) DOM.broadcastInput.value = "";
	});
};
DOM.broadcastInput.onkeydown = e => { if(e.key === "Enter") DOM.broadcastSend.click(); };

// the reset-all: the stacks file and every live stack go back to the default
// buy-in — the ack carries the count, the views refresh behind it
DOM.resetAll.onclick = () => {
	emit("adminResetAll", {}).then(ack => {
		if(report(ack, "Everyone is reset to " + (ack && ack.chips) + " chips")) refresh();
	});
};

DOM.signOut.onclick = () => signOut();

DOM.login.onclick = () => {
	let pw = DOM.password.value;
	if(!pw) DOM.gateMsg.textContent = "⚠ the password is required";
	else signIn(pw);
};
DOM.password.onkeydown = e => { if(e.key === "Enter") DOM.login.click(); };

// keep the views live between pushes: joins, leaves, and the game's own
// chip movements all land within a poll
let poll = setInterval(refresh, POLL_MS);
if(poll && poll.unref) poll.unref(); // jsdom tests: don't hold the loop open