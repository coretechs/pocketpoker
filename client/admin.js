// client/admin.js — the admin back office: password gate, live roster with
// sits and kicks, table management, the session view, the editable bank of
// every account's balance, the ledger of admin chip changes, the settled
// hands' history with its step-through viewer, and announcements.
//
// A standalone page beside the game client: it signs one socket in with the
// admin password, then renders three keyed tables — players, tables,
// sessions — a keyed bank of every account's off-table balance whose rows
// carry the admin's one chip edit (the balance, set outright), a ledger of
// every admin chip change, and a history of every settled hand whose View
// steps through the record street by street, and lets the admin sit a player
// out, kick one off the table, end a session, create a table with its blinds
// config or a join password, start, close, or delete one, announce to every
// table, and reset every player's balance back to the default buy-in. The
// stacks on the felt are no edit surface: the bank's figure reaches them at
// the next buy-in.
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
	bankBody: document.getElementById("bankBody"),
	ledgerBody: document.getElementById("ledgerBody"),
	historyBody: document.getElementById("historyBody"),
	handViewer: document.getElementById("handViewer"),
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
const bankRows = new Map();      // bank: account id → row element refs

// the open history viewer: { data (the adminHistoryHand ack), step (index) },
// or null when none is open. The steps ride the ack whole, so stepping never
// re-asks the server
let handView = null;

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
socket.on("adminLedger", ledger => renderLedger(ledger));

// no "error" listener: every admin failure rides its ack, which report()
// and the action handlers log — an event channel beside it doubled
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

// every view re-polls: pushes cover the roster, the registry, and the
// ledger, but the sessions, the bank's own movements (the buy-ins and
// cash-outs), the game's chip movements, and the settled hands land within
// a poll
async function refresh () {
	let [ roster, tables, sessions, ledger, bank, history ] = await Promise.all([
		emit("adminRoster", {}),
		emit("adminTables", {}),
		emit("adminSessions", {}),
		emit("adminLedger", {}),
		emit("adminBank", {}),
		emit("adminHistory", {})
	]);
	// render only what came back: a missing field is no news, not an empty view
	if(roster && roster.ok && roster.players) renderRoster(roster.players);
	if(tables && tables.ok && tables.tables) renderTables(tables.tables);
	if(sessions && sessions.ok && sessions.sessions) renderSessions(sessions.sessions);
	if(ledger && ledger.ok && ledger.ledger) renderLedger(ledger.ledger);
	if(bank && bank.ok && bank.bank) renderBank(bank.bank);
	if(history && history.ok && history.hands) renderHistory(history.hands);
	if([ roster, tables, sessions, ledger, bank, history ].some(a => a && a.code === "not-admin")) showGate();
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
	bankRows.clear();
	handView = null;
	DOM.rosterBody.innerHTML = "";
	DOM.tablesBody.innerHTML = "";
	DOM.sessionsBody.innerHTML = "";
	DOM.bankBody.innerHTML = "";
	DOM.ledgerBody.innerHTML = "";
	DOM.historyBody.innerHTML = "";
	DOM.handViewer.innerHTML = "";
	DOM.handViewer.hidden = true;
	DOM.adminMsg.innerHTML = "&nbsp;";
	DOM.broadcastInput.value = "";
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

// ---- the roster: players, sits, and kicks ----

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

// the kick: the player goes now — the seat stands, the session ends,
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
		buttonCell = document.createElement("td");

	chips.className = "rosterChips";
	bet.className = "rosterBet";

	// the roster reads: the chips column is the seat's live stack, and no
	// edit surface — the admin's chip hand lands on the bank's rows alone
	let sit = document.createElement("button");
	sit.textContent = "Sit out";
	sit.title = "Sit the player out — the seat and chips stay, the rounds skip them";
	sit.onclick = () => sitOut(tr.dataset.playerId);

	let kick = document.createElement("button");
	kick.textContent = "Kick";
	kick.title = "Kick the player off the table — the seat stands, the session ends, and their window steps back to the lobby";
	kick.onclick = () => kickPlayer(tr.dataset.playerId);

	buttonCell.classList.add("actions");
	buttonCell.append(sit, kick);
	tr.append(dot, name, table, status, chips, bet, buttonCell);

	return { tr: tr, dot: dot, name: name, table: table, status: status, chips: chips, bet: bet, sit: sit, kick: kick };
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
		// a player already sitting out holds nothing to sit out — and the
		// lobby browser holds no seat and no session at all: the table-side
		// actions (Sit out, Kick) have nothing to act on, so the row reads
		// as the browser it is
		let inLobby = p.status === "lobby";
		row.kick.hidden = inLobby;
		row.sit.hidden = inLobby || !!p.away;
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
		// and the buttons stop where the gate stops. The file's tables are
		// the seed, not the run: neither close nor delete touches them —
		// only the create line's tables go
		row.start.disabled = !(t.status === "waiting" && t.players >= 2);
		row.start.title = "Start a hand now — no dealer needed";
		row.close.disabled = t.players !== 0 || !!t.home || !!t.default;
		row.close.title = t.home ? "The home table is permanent" :
			t.default ? "A default table — it stands until the next boot, so it never closes" :
			"Close the table — it must hold no players";
		row.del.disabled = !!t.home || !!t.default;
		row.del.title = t.home ? "The home table is permanent" :
			t.default ? "A default table — it returns on the next boot, so it never deletes" :
			"Delete the table even with players seated — their windows step back to the lobby";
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
	kick.title = "Kick the player off the table now — the seat stands, the session ends, and their window steps back to the lobby";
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

// ---- the bank: every account's off-table balance, and the admin's chip edit ----

// the admin's edit: the balance, set outright. The bank is the one place the
// admin's chip hand lands — the stacks on the felt are the run's own money,
// and the new figure reaches them at the next buy-in
function setBalance (id, value) {
	emit("adminSetBalance", { playerId: id, balance: value }).then(ack => {
		if(ack && ack.ok) {
			let row = bankRows.get(id);
			DOM.adminMsg.textContent = (row ? row.name.textContent : id) + " set to " + ack.balance + " chips";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

// one keyed row per account, by name — the row carries the balance and the
// admin's Set, so it updates in place like the roster's and the two-second
// poll never eats a typed value. The id rides the name's title: the bank's
// own key, opaque, but the one thing that tells two nameless entries apart
function buildBankRow () {
	let tr = document.createElement("tr"),
		name = document.createElement("td"),
		balance = document.createElement("td"),
		inputCell = document.createElement("td"),
		buttonCell = document.createElement("td");

	let input = document.createElement("input");
	input.type = "number";
	input.min = "0";
	input.step = "1";
	input.title = "New balance (whole chips, 0 or more)";

	let set = document.createElement("button");
	set.textContent = "Set";
	set.title = "Set the account's bank balance outright — the stacks on the felt ride untouched until the next buy-in";
	set.onclick = () => {
		let value = Number(input.value);
		if(input.value === "" || !Number.isInteger(value) || value < 0) {
			DOM.adminMsg.textContent = "⚠ enter a whole number of chips, 0 or more";
			return;
		}
		setBalance(tr.dataset.playerId, value);
		input.value = "";
	};
	input.onkeydown = e => { if(e.key === "Enter") set.click(); };

	buttonCell.classList.add("actions");
	buttonCell.append(set);
	inputCell.append(input);
	tr.append(name, balance, inputCell, buttonCell);

	return { tr: tr, name: name, balance: balance, input: input, set: set };
}

function renderBank (entries) {
	let seen = new Set();

	for(let e of entries) {
		seen.add(e.id);

		let row = bankRows.get(e.id);
		if(!row) {
			row = buildBankRow();
			row.tr.dataset.playerId = e.id;
			bankRows.set(e.id, row);
			DOM.bankBody.append(row.tr);
		}

		row.name.textContent = e.name || e.id;
		row.name.title = e.id;
		row.balance.textContent = e.balance;
	}

	for(let [ id, row ] of bankRows) {
		if(!seen.has(id)) {
			row.tr.remove();
			bankRows.delete(id);
		}
	}
}

// ---- the ledger: the admin's own chip changes, the file's whole history ----

// every admin chip change, newest first, one row each. Nothing here holds
// focus or a typed value, so the body rebuilds wholesale instead of
// carrying keyed rows.
function renderLedger (entries) {
	DOM.ledgerBody.innerHTML = "";

	for(let e of entries) {
		let tr = document.createElement("tr"),
			when = document.createElement("td"),
			who = document.createElement("td"),
			where = document.createElement("td"),
			change = document.createElement("td"),
			deltaCell = document.createElement("td");

		let stamp = new Date(e.at);
		when.textContent = stamp.toLocaleString();
		when.title = stamp.toISOString();

		who.textContent = e.name || e.playerId;
		who.title = e.playerId;

		// the table the seat was held at — an entry from before the field
		// simply reads without one
		where.textContent = e.table || "—";

		// an entry with no walk to show reads "—"; the delta colours the rest
		let delta = e.from === null ? null : e.to - e.from;
		change.textContent = (e.from === null ? "—" : String(e.from)) + " → " + e.to;
		deltaCell.textContent = delta === null ? "new" : delta > 0 ? "+" + delta : String(delta);
		if(delta !== null && delta !== 0) deltaCell.className = delta > 0 ? "ledgerUp" : "ledgerDown";

		tr.append(when, who, where, change, deltaCell);
		DOM.ledgerBody.append(tr);
	}
}

// ---- the history: the settled hands, and the step-through viewer ----

// the street labels, by the engine's stage number (0 is the deal's own, the
// stage before the first card)
const STREETS = [ "Deal", "Preflop", "Flop", "Turn", "River" ];

// one row per settled hand, newest first. Nothing here holds focus or a typed
// value, so the body rebuilds wholesale like the ledger's — the open viewer
// beside it is separate state and survives the rebuild
function renderHistory (hands) {
	DOM.historyBody.innerHTML = "";

	for(let h of hands) {
		let tr = document.createElement("tr"),
			when = document.createElement("td"),
			table = document.createElement("td"),
			round = document.createElement("td"),
			players = document.createElement("td"),
			board = document.createElement("td"),
			winners = document.createElement("td"),
			rank = document.createElement("td"),
			pots = document.createElement("td"),
			buttonCell = document.createElement("td");

		let stamp = new Date(h.at);
		when.textContent = stamp.toLocaleString();
		when.title = stamp.toISOString();

		table.textContent = h.table;
		round.textContent = h.round;
		players.textContent = (h.players || []).join(", ");
		board.textContent = (h.board && h.board.length) ? h.board.join(" ") : "—";
		winners.textContent = (h.winners && h.winners.length) ? h.winners.join(", ") : "—";
		// an uncontested win carries no rank — the unshown hand would be theater
		rank.textContent = h.rank || "—";
		pots.textContent = (h.pots && h.pots.length) ? h.pots.join(" + ") : "—";

		let view = document.createElement("button");
		view.textContent = "View";
		view.title = "Step through the hand street by street";
		view.onclick = () => openHandViewer(h.table, h.round);

		buttonCell.classList.add("actions");
		buttonCell.append(view);
		tr.append(when, table, round, players, board, winners, rank, pots, buttonCell);
		DOM.historyBody.append(tr);
	}
}

// the viewer's fetch: the record re-run into its steps, and the whole stream
// rides the ack — stepping is a local walk
function openHandViewer (table, round) {
	emit("adminHistoryHand", { table: table, round: round }).then(ack => {
		if(ack && ack.ok) {
			handView = { data: ack, step: 0 };
			renderHandViewer();
		}
		else if(ack && ack.code === "not-admin") showGate();
		else fail(ack && ack.message);
	});
}

// a card face from the repo's own images — the same faces the felt wears
function cardImg (card) {
	let img = document.createElement("img");
	img.className = "handCard";
	img.src = "images/" + card + ".svg";
	img.alt = card;
	return img;
}

// the event line's phrase: who did what, off the record's own event. The deal
// step carries no event and reads as the deal itself; the fold event is the
// off-turn sit-out fold, the stand the mid-hand leave
function stepText (data, step) {
	let ev = step.event;
	if(!ev) return "The hand is dealt — blinds " + data.sb + "/" + data.bb;

	let name = (data.roster.find(r => r.id === ev.who) || {}).name || ev.who;
	if(ev.type === "stand") return name + " leaves the table";
	if(ev.type === "fold") return name + " folds";

	let what = ev.action === "raise" ? "raises to " + ev.to :
		ev.action === "call" ? "calls" :
		ev.action === "check" ? "checks" :
		ev.action === "fold" ? "folds" : ev.action;
	return name + " " + what + (ev.timedOut ? " (timed out)" : "");
}

// the viewer, rebuilt wholesale on every step: the controls, the hand's
// meta line, the board, the seats with their cards, the pot, the event that
// carried to here, and — on the settled step — the result
function renderHandViewer () {
	let v = DOM.handViewer;
	v.innerHTML = "";
	if(!handView) {
		v.hidden = true;
		return;
	}
	v.hidden = false;

	let data = handView.data,
		steps = data.steps,
		step = steps[Math.min(handView.step, steps.length - 1)],
		dealer = (data.roster[data.button] || {}).name;

	let el = (tag, cls, text) => {
		let e = document.createElement(tag);
		if(cls) e.className = cls;
		if(text !== undefined) e.textContent = text;
		return e;
	};

	// the control bar: the counter, the street, the walk, the close
	let prev = el("button", null, "◀");
	prev.id = "handPrev";
	prev.title = "One step back";
	prev.disabled = handView.step === 0;
	prev.onclick = () => { if(handView.step > 0) { handView.step--; renderHandViewer(); } };

	let next = el("button", null, "▶");
	next.id = "handNext";
	next.title = "One step forward";
	next.disabled = handView.step >= steps.length - 1;
	next.onclick = () => { if(handView.step < steps.length - 1) { handView.step++; renderHandViewer(); } };

	let closeBtn = el("button", null, "Close");
	closeBtn.id = "handClose";
	closeBtn.title = "Close the viewer";
	closeBtn.onclick = () => { handView = null; renderHandViewer(); };

	let bar = el("div", "viewerBar");
	bar.append(
		prev, next,
		el("span", "viewerStep", "Step " + (handView.step + 1) + " / " + steps.length),
		el("span", "viewerStreet", STREETS[step.stage] || "Street " + step.stage),
		el("span", "viewerEvent", stepText(data, step)),
		closeBtn
	);
	v.append(bar);

	// the meta line: which hand, where, at what blinds, who held the button
	v.append(el("p", "viewerMeta",
		"Hand #" + data.round + " — " + data.table + " — blinds " + data.sb + "/" + data.bb + " — button " + (dealer || "?")));

	// the board as it stands at this step
	let board = el("div", "viewerBoard");
	for(let card of step.board) board.append(cardImg(card));
	v.append(board);

	// the seats, seat order: cards when they hold a live hand, the state tags
	// otherwise, the turn riding the name
	let inFront = 0;
	for(let p of step.players) {
		let row = el("div", "viewerPlayer" + (p.folded ? " folded" : ""));
		row.append(el("span", "viewerName", (step.turn === p.id ? "▸ " : "") + p.name));

		let cards = el("span", "viewerHand");
		if(p.hand.length && p.hand[0] !== "Fold") for(let card of p.hand) cards.append(cardImg(card));
		else if(p.away || !p.hand.length) cards.textContent = "sitting out";
		else cards.textContent = "folded";
		row.append(cards);

		inFront += p.wager;
		row.append(el("span", "viewerChips", p.chips));
		if(p.wager) row.append(el("span", "viewerBet", "bet " + p.wager));
		if(p.allIn) row.append(el("span", "viewerAllIn", "all-in"));
		v.append(row);
	}

	// the pot: the pushed wagers plus what the street still holds in front
	v.append(el("p", "viewerPot", "Pot " + (step.pot + inFront) + (step.over ? " — hand over" : "")));

	// the settled step's result: the rank, the winners, and the pots' amounts
	if(step.over && data.result) {
		let r = data.result;
		v.append(el("p", "viewerResult",
			(r.rank ? r.rank + " — " : "") +
			(r.winners || []).join(", ") + " takes " +
			(r.pots || []).map(p => p.amount).join(" + ")));
	}
}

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

// the reset-all: every live stack goes back to the default buy-in — the ack
// carries the count, the views refresh behind it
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