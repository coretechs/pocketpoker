// client/admin.js — the admin back office: password gate, live roster, chip
// overrides.
//
// A standalone page beside the game client: it signs one socket in with the
// admin password, renders every seated player as a keyed row, and lets the
// admin override a stack. The roster refreshes on server pushes, after every
// override, and on a two-second poll — rows update in place so a number
// input never loses focus or the admin's typed value.

// how often the roster re-polls while signed in, between server pushes. The
// export is also load-bearing: with no module syntax at all, Node parses a
// .js in this typeless package as CommonJS, and the ?v= cache-bust the jsdom
// tests re-import with would keep hitting one cached evaluation.
export const POLL_MS = 2000;

const DOM = {
	password: document.getElementById("adminPassword"),
	login: document.getElementById("adminLogin"),
	gateMsg: document.getElementById("gateMsg"),
	gate: document.getElementById("gate"),
	roster: document.getElementById("roster"),
	body: document.getElementById("rosterBody"),
	msg: document.getElementById("rosterMsg")
};

const STATUS_TEXT = { waiting: "waiting", inhand: "in hand", showdown: "showdown", stood: "stood" };

const socket = io(window.location.origin, { autoConnect: true });

const rows = new Map(); // player id → row element refs

socket.on("connect", () => {
	// a stored password re-signs the fresh socket automatically
	let pw = sessionStorage.getItem("adminPassword");
	if(pw) signIn(pw);
});

socket.on("disconnect", () => {
	// the server forgot this socket on the way out; the next connect re-signs
	DOM.msg.textContent = "⚠ disconnected";
});

socket.on("adminRoster", players => renderRoster(players));

socket.on("error", e => fail(e && e.message));

function emit (msg, payload) {
	return new Promise(resolve => socket.emit(msg, payload, ack => resolve(ack)));
}

function fail (message) {
	// errors land wherever the reader is: the gate while signing in, the
	// roster once signed in
	(DOM.roster.hidden ? DOM.gateMsg : DOM.msg).textContent = "⚠ " + message;
}

async function signIn (pw) {
	let ack = await emit("adminLogin", { password: pw });
	if(ack && ack.ok) {
		sessionStorage.setItem("adminPassword", pw);
		DOM.gate.hidden = true;
		DOM.roster.hidden = false;
		DOM.gateMsg.textContent = "";
		renderRoster(ack.players || []);
	}
	else {
		sessionStorage.removeItem("adminPassword");
		fail(ack && ack.message);
	}
}

async function refresh () {
	let ack = await emit("adminRoster", {});
	if(ack && ack.ok) renderRoster(ack.players || []);
	else if(ack && ack.code === "not-admin") showGate();
}

function showGate () {
	DOM.gate.hidden = false;
	DOM.roster.hidden = true;
	DOM.gateMsg.textContent = "⚠ session lost — sign in again";
}

function setChips (id, value) {
	emit("adminSetChips", { playerId: id, chips: value }).then(ack => {
		if(ack && ack.ok) {
			let row = rows.get(id);
			DOM.msg.textContent = (row ? row.name.textContent : id) + " set to " + ack.chips + " chips";
			refresh();
		}
		else if(ack && ack.code === "not-admin") showGate();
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

	let input = document.createElement("input");
	input.type = "number";
	input.min = "0";
	input.step = "1";
	input.title = "New chip count (whole chips, 0 or more)";

	let button = document.createElement("button");
	button.textContent = "Set";
	button.onclick = () => {
		let value = Number(input.value);
		if(input.value === "" || !Number.isInteger(value) || value < 0) {
			DOM.msg.textContent = "⚠ enter a whole number of chips, 0 or more";
			return;
		}
		setChips(tr.dataset.playerId, value);
		input.value = "";
	};
	input.onkeydown = e => { if(e.key === "Enter") button.click(); };

	inputCell.append(input);
	buttonCell.append(button);
	tr.append(dot, name, table, status, chips, bet, inputCell, buttonCell);

	return { tr: tr, dot: dot, name: name, table: table, status: status, chips: chips, bet: bet, input: input };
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
			DOM.body.append(row.tr);
		}

		// update in place: the number inputs keep focus and their typed values
		row.tr.className = p.status === "stood" ? "stood" : "";
		row.dot.textContent = p.connected ? "●" : "○";
		row.dot.className = p.connected ? "on" : "off";
		row.dot.title = p.connected ? "connected" : "disconnected";
		row.name.textContent = p.name;
		row.table.textContent = p.table;
		row.status.textContent = STATUS_TEXT[p.status] || p.status;
		row.chips.textContent = p.chips;
		row.bet.textContent = p.wager ? "bet " + p.wager : "";
	}

	for(let [ id, row ] of rows) {
		if(!seen.has(id)) {
			row.tr.remove();
			rows.delete(id);
		}
	}

	// the status line is event-driven: it waits until the next override,
	// error, or empty table replaces it
	if(!players.length) DOM.msg.textContent = "No players seated.";
}

DOM.login.onclick = () => {
	let pw = DOM.password.value;
	if(!pw) DOM.gateMsg.textContent = "⚠ the password is required";
	else signIn(pw);
};
DOM.password.onkeydown = e => { if(e.key === "Enter") DOM.login.click(); };

// keep the roster live between pushes: joins, leaves, and the game's own
// chip movements all land within a poll
let poll = setInterval(refresh, POLL_MS);
if(poll && poll.unref) poll.unref(); // jsdom tests: don't hold the loop open