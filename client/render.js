// client/render.js — render(state): redraws the page from the snapshot.
//
// No game logic lives here: everything drawn is derived from STATE, and user
// intents are forwarded to actions.js. Sections re-render in place, keyed by
// player id, and only when their content signature changes.

import { STATE, togglePeek, notify } from "./state.js";
import { join, leave, logOut, chat, start, act, show, setAway, browse } from "./actions.js";

const DOM = {
	gate: document.getElementById("gate"),
	nameInput: document.getElementById("nameInput"),
	passwordInput: document.getElementById("passwordInput"),
	nameGo: document.getElementById("nameGo"),
	playerName: document.getElementById("playerName"),
	playerMeta: document.getElementById("playerMeta"),
	conn: document.getElementById("conn"),
	connLabel: document.getElementById("connLabel"),
	tableInfo: document.getElementById("tableInfo"),
	leave: document.getElementById("leave"),
	away: document.getElementById("away"),
	logout: document.getElementById("logout"),
	lobby: document.getElementById("lobby"),
	lobbyBank: document.getElementById("lobbyBank"),
	lobbyList: document.getElementById("lobbyList"),
	lobbyPlayers: document.getElementById("lobbyPlayers"),
	main: document.getElementById("main"),
	player: document.getElementById("player"),
	gameCards: document.getElementById("gameCards"),
	pot: document.getElementById("pot"),
	playerBox: document.getElementById("playerBox"),
	playerCards: document.getElementById("playerCards"),
	playerButtons: document.getElementById("playerButtons"),
	playerList: document.getElementById("playerList"),
	statusLine: document.getElementById("statusLine"),
	chatRow: document.getElementById("chatRow"),
	chatInput: document.getElementById("chatInput"),
	chatSend: document.getElementById("chatSend"),
	feeds: document.getElementById("feeds"),
	messages: document.getElementById("messages"),
	chatLog: document.getElementById("chatLog")
};

const BACK = "b1fv";
const KIND_CLASS = {
	error: "logError", result: "logResult", chat: "logChat", action: "logAction",
	street: "logStreet", hand: "logHand", join: "logJoin", leave: "logLeave"
};

const seatEls = new Map(); // player id → row element refs
let boardSig = "", handSig = "", handCards = "", logSig = "", chatSig = "", statusSig = "", actionsSig = "", lobbySig = "", lobbyPlayersSig = "";
let lastPotTotal = null;

function el (tag, cls, text) {
	let e = document.createElement(tag);
	if(cls) e.className = cls;
	if(text !== undefined) e.textContent = text;
	return e;
}

function cardImg (card, cls) {
	let img = document.createElement("img");
	img.className = "fade-in-image" + (card === BACK ? " cardBack" : "") + (cls ? " " + cls : "");
	img.src = "images/" + card + ".svg";
	img.alt = card;
	return img;
}

export function initDom () {
	DOM.leave.onclick = () => leave();
	DOM.logout.onclick = () => logOut();

	// the login gate's prompt: the trimmed name and the password are the
	// login — the pair *is* the account — stored the moment they are given,
	// before any table, and the gate stands down under the next render. The
	// gate's answer re-browses with the pair, so the grant's figure and the
	// derived id land before the first table pick. An empty name or password
	// leaves the gate up, the focus riding the field to fill. The name
	// field's maxlength matches the server's cap (handlers' join, str 24);
	// the password's matches the account's (64)
	const takeLogin = () => {
		let name = DOM.nameInput.value.trim(),
			password = DOM.passwordInput.value.trim();
		if(!name) {
			DOM.nameInput.focus();
			return;
		}
		if(!password) {
			DOM.passwordInput.focus();
			return;
		}
		STATE.playerName = name;
		STATE.playerPassword = password;
		localStorage.setItem("playerName", name);
		localStorage.setItem("playerPassword", password);
		DOM.nameInput.value = "";
		DOM.passwordInput.value = "";
		notify();
		browse();
	};
	DOM.nameGo.onclick = takeLogin;
	DOM.nameInput.onkeydown = e => { if(e.key === "Enter") takeLogin(); };
	DOM.passwordInput.onkeydown = e => { if(e.key === "Enter") takeLogin(); };

	DOM.playerCards.onclick = () => {
		if(STATE.snapshot && STATE.snapshot.status !== "showdown") togglePeek();
	};

	const sendChat = () => {
		let text = DOM.chatInput.value.trim();
		if(text) {
			chat(text);
			DOM.chatInput.value = "";
		}
	};
	DOM.chatSend.onclick = sendChat;
	DOM.chatInput.onkeydown = e => { if(e.key === "Enter") sendChat(); };
}

export function render () {
	let s = STATE.snapshot;
	renderGate();
	renderHeader(s);
	renderLobby();
	renderSeats(s);
	renderBoard(s);
	renderPot(s);
	renderHand(s);
	renderActions(s);
	renderStatus(s);
	renderLog();
	renderChat();
}

// ticks the countdown labels between full renders
export function renderTimers () {
	let now = Date.now();
	for(let e of document.querySelectorAll("[data-countdown]")) {
		e.textContent = Math.max(0, Math.ceil((Number(e.dataset.countdown) - now) / 1000)) + "s";
	}
}

// the login gate stands between the page and the game until the browser
// holds the pair — a first visit lands on the title page, and every visit
// after opens straight through. There is nothing to refuse: a wrong password
// isn't wrong, it's another account, and the gate rises only while the pair
// is incomplete. The gate is an overlay, so the page beneath renders as
// usual — the lobby waits under it, the table pick one click away
function renderGate () {
	let up = !STATE.playerName || !STATE.playerPassword;
	if(DOM.gate.hidden === !up) return; // already in the wanted state
	DOM.gate.hidden = !up;
	if(up) {
		DOM.nameInput.value = STATE.playerName;
		(DOM.nameInput.value ? DOM.passwordInput : DOM.nameInput).focus();
	}
}

function renderHeader (s) {
	let seated = !!s;
	// the lobby stands in for the table view until a seat is taken
	DOM.lobby.hidden = seated;
	DOM.main.hidden = !seated;
	DOM.player.hidden = !seated;
	DOM.chatRow.hidden = !seated;
	// the table info rides the header's middle, and the seat controls ride
	// right after it: the way out — one button for every view that has a
	// table: your seat or the watch alike (the lobby has nothing to leave) —
	// and the sit-out toggle, which only a held seat carries. The Log out
	// button rides the cluster's end, but it is the login's, not the seat's:
	// up with the name, seated or in the lobby alike
	DOM.tableInfo.textContent = seated ? s.table + "  ·  blinds " + s.sb + "/" + s.bb : "";
	// an escalating table's header carries its place in the schedule and the
	// next level: a ticking countdown when minutes drive it (renderTimers
	// fills the data-countdown span), the opening hand's number when rounds do
	if(seated && s.escalation) {
		let esc = s.escalation,
			more = el("span", null, "  ·  level " + (esc.level + 1) + "/" + esc.levels.length);
		if(esc.next) {
			more.append(", next " + esc.next.sb + "/" + esc.next.bb);
			if(esc.next.at) {
				let countdown = el("span", null, " in ");
				let tick = el("span", null, "");
				tick.dataset.countdown = clientTime(esc.next.at);
				countdown.append(tick);
				more.append(countdown);
			}
			else more.append(" at hand " + esc.next.hand);
		}
		DOM.tableInfo.append(more);
	}
	DOM.leave.hidden = !seated;
	DOM.logout.hidden = !STATE.playerName;
	// the feeds belong to the table: the lobby stands in their place, the
	// chat's own window and the game log alike staying out of its way
	DOM.feeds.hidden = !seated;
	// the sit-out toggle rides the header beside the way out: your seat's
	// state, not the table's — out of the rounds (the seat, the chips, and
	// the session all stay; the next deal skips the seat) or back in.
	// Mid-hand, the toggle out folds the live hand at once. The watch holds
	// no seat, and the toggle goes with it.
	let seat = s ? s.players.find(p => p.id === STATE.playerId) || null : null;
	DOM.away.hidden = !seat;
	if(seat) {
		DOM.away.textContent = seat.away ? "Back in" : "Sit out";
		DOM.away.title = seat.away
			? "Rejoin the rounds — the next deal deals you cards"
			: "Sit out the rounds — your seat and chips stay";
		DOM.away.onclick = () => setAway(!seat.away);
	}
	// the identity arm in the player box is the fallback for the
	// seated-without-a-seat view — the watch — whose name carries the
	// spectating suffix; it stands down the moment you hold a seat
	DOM.playerMeta.hidden = !!seat;
	DOM.playerName.textContent = seated ?
		STATE.playerName + (s.spectator ? " (spectating)" : "") :
		"";
	renderConn();
}

// the connection lamp on the header's left: lit green on the socket, dark
// red while it is down (the socket reconnects on its own)
function renderConn () {
	DOM.conn.classList.toggle("off", !STATE.socketConnected);
	DOM.connLabel.textContent = STATE.socketConnected ? "Connected" : "Disconnected";
}

// the multi-table lobby: the bank's figure on top, the tables on offer on
// the left, the connected players' column on the right
function renderLobby () {
	if(DOM.lobby.hidden) return;
	renderLobbyBank();
	renderLobbyTables();
	renderLobbyPlayers();
}

// the bank's figure above the lobby's columns: the player's off-table
// balance, fed by the acks (the connect's browse, the join's, the leave's).
// The line stands while the figure is known and steps down while it is not
// — a bankless server carries no figure, and the lobby simply reads without
function renderLobbyBank () {
	let bank = STATE.bank,
		text = typeof bank === "number" ? "Your bank: " + bank + " chips" : "";
	DOM.lobbyBank.hidden = !text;
	if(DOM.lobbyBank.textContent !== text) DOM.lobbyBank.textContent = text;
}

// name, seats, and blinds of every table on offer
function renderLobbyTables () {
	let sig = JSON.stringify(STATE.tables);
	if(sig === lobbySig) return;
	lobbySig = sig;

	DOM.lobbyList.innerHTML = "";
	if(!STATE.tables.length) {
		// the default tables seed from the server's tables.json and land on
		// the first browse — a join never opens a table — so this is the beat
		// before they land, not an invitation to name one
		DOM.lobbyList.append(el("span", "hint", "Waiting for the tables…"));
		return;
	}

	for(let t of STATE.tables) {
		// a full table shows the cap in place of the status and gives up its
		// Join button: the server would refuse a fresh joiner anyway — the
		// watch takes no seat, though, so its Spec button never gives up
		let full = typeof t.max === "number" && t.players >= t.max,
			// the escalating table's trigger word, singular on a one: it rides
			// the row's cue — "↑2 rounds", "↑5 minutes" — and the schedule's
			// title in the blinds cell alike
			escUnit = !t.escalation ? "" :
				t.escalation.unit === "minutes" ? (t.escalation.every === 1 ? "minute" : "minutes") :
				(t.escalation.every === 1 ? "round" : "rounds"),
			esc = t.escalation ? el("span", "lobbyEsc", "↑" + t.escalation.every + " " + escUnit) : null,
			// the row's own shape is two columns — the text and the buttons' —
			// the text reading as two lines (the name above the description)
			// on every width; the phone folds the buttons' pair beneath the
			// text, the desktop keeps it at the row's end, all of it the CSS
			row = el("div", "lobbyTable"),
			info = el("div", "lobbyInfo"),
			detail = el("div", "lobbyDetail"),
			btns = el("div", "lobbyBtns"),
			name = el("span", "lobbyName", t.name),
			players = el("span", "lobbyPlayers", t.players + (t.players === 1 ? " player" : " players")),
			blinds = el("span", "lobbyBlinds", "blinds " + t.sb + "/" + t.bb),
			status = el("span", "lobbyStatus", full ? "full" : t.status === "inhand" ? "in hand" : t.status),
			joinBtn = el("button", "btnQuiet", "Join"),
			specBtn = el("button", "btnQuiet", "Spec");

		// the escalating table's schedule rides the blinds cell's title
		if(t.escalation) {
			blinds.title = "Escalates every " + t.escalation.every + " " + escUnit + ": " +
				t.escalation.levels.map(p => p[0] + "/" + p[1]).join(", ");
		}

		joinBtn.onclick = () => enterTableFromLobby(t.name, false);
		joinBtn.disabled = full;
		joinBtn.title = full ? "The table holds " + t.max + " players" : "";
		specBtn.onclick = () => enterTableFromLobby(t.name, true);
		specBtn.title = "Watch the table without taking a seat";

		// the locked table's padlock rides the name: joining asks for its
		// password (the registry carries the flag, never the password)
		if(t.locked) {
			name.textContent = "🔒 " + t.name;
			name.title = "Password protected — joining asks for the password";
		}

		row.append(info, btns);
		info.append(name, detail);
		detail.append(players, blinds);
		if(esc) detail.append(esc);
		detail.append(status);
		btns.append(joinBtn, specBtn);
		DOM.lobbyList.appendChild(row);
	}
}

// the connected players' column: every session holding a live socket, by
// the table it holds — the seat's name plain, the watch cued — and the
// lobby browsers beside them, "in the lobby" where a table would read. The
// lobby's own browse carries no session, so the list is the server's alone:
// whoever is here now, not who was
function renderLobbyPlayers () {
	let players = STATE.players || [],
		sig = JSON.stringify(players);
	if(sig === lobbyPlayersSig) return;
	lobbyPlayersSig = sig;

	DOM.lobbyPlayers.innerHTML = "";
	DOM.lobbyPlayers.append(el("div", "hint",
		!players.length ? "Nobody connected yet…" :
		players.length === 1 ? "1 player connected" : players.length + " players connected"));

	for(let p of players) {
		let row = el("div", "lobbyPlayer"),
			name = el("span", "lobbyPlayerName", p.name),
			where = el("span", "lobbyPlayerWhere",
				p.status === "watching" ? "watching " + p.table :
				p.status === "lobby" ? "in the lobby" :
				p.table);
		row.append(name, where);
		DOM.lobbyPlayers.appendChild(row);
	}
}

// take a seat at — or take up a watch over — the table picked in the lobby:
// the identity is the login's stored name (the gate asked for it before the
// lobby ever stood), a locked table asks for its password — the answer is
// remembered for this page's later joins, and a wrong one is forgotten by
// the ack (actions.js), so the next click asks anew — and the seat asks how
// many chips to bring: the buy-in is the player's own pick from the bank's
// figure (the browse's ack carried it), the server clamping to the balance.
// No figure — a bankless server, a browse yet to land — asks nothing and
// rides the server's default buy-in; the watch takes no seat and asks
// nothing either
function enterTableFromLobby (tableName, spectator) {
	let locked = STATE.tables.some(t => t.name === tableName && t.locked);
	if(locked && !STATE.tablePasswords[tableName]) {
		let pw = window.prompt("Password for " + tableName + "?");
		if(!pw || !pw.trim()) return;
		STATE.tablePasswords[tableName] = pw.trim();
	}

	let buyIn;
	if(!spectator && typeof STATE.bank === "number") {
		let raw = window.prompt("How many chips to bring to " + tableName + "? (bank " + STATE.bank + ")", String(STATE.bank));
		if(raw === null) return; // cancelled: the join waits for the next click
		let ask = Number(raw.trim());
		if(!Number.isInteger(ask) || ask < 0) return;
		buyIn = ask;
	}

	// the picked table's name rides the join — and a refused join (table-full,
	// name-taken, bad-password) must not leave the in-memory resume pointing
	// at the table that refused it, or a reconnect auto-resumes onto it
	// (actions' connect) and is refused again. The refused join's own restore:
	// join()'s bad-password forget rides before this, keyed on the refused
	// table's name, which is what the refusal is about
	let prevTable = STATE.tableName,
		prevSpectator = STATE.spectator;
	STATE.tableName = tableName;
	STATE.spectator = !!spectator;
	join(buyIn).then(ack => {
		if(!ack || !ack.ok) {
			STATE.tableName = prevTable;
			STATE.spectator = prevSpectator;
		}
	});
}

// "Ann", "Ann and Bob", "Ann, Bob and Cal" — the server log's join, mirrored
// so the waiting hint reads the way the start refusal does
function listJoin (names) {
	if(names.length < 3) return names.join(" and ");
	return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

// a server deadline in this page's clock: the countdown spans tick against
// the client's Date.now() (renderTimers), while the deadlines ride the wire
// as the server's epochs — the hello's offset (STATE.serverOffset) keeps a
// skewed clock from misreading or freezing them (0 until the first hello)
function clientTime (serverTs) {
	return serverTs - STATE.serverOffset;
}

// a countdown span: the clock ticks in place (renderTimers), and the role +
// label give assistive tech a name for it — the text alone is just "12s"
function countdownSpan (endsAt, label) {
	let cd = el("span", "countdown");
	cd.dataset.countdown = clientTime(endsAt);
	cd.setAttribute("role", "timer");
	cd.setAttribute("aria-label", label);
	return cd;
}

function renderActions (s) {
	let box = DOM.playerButtons,
		legal = s && s.you && s.turn === STATE.playerId ? s.you.legal : null,
		// the uncontested win's show button: the server gates it on you.showable
		showable = !!(s && s.status === "showdown" && s.you && s.you.showable),
		sig = s ? [ s.status, s.turn === STATE.playerId, legal ? JSON.stringify(legal) : "", showable ? "show" : "" ].join(":") : "none";

	if(sig === actionsSig) return;
	actionsSig = sig;

	box.innerHTML = "";
	if(!s) return;

	// the action area stands in two columns: the actions on the left, and —
	// when the stack can raise — the raise component on the right. The area
	// runs the full width of the row; the views below fill its left column.
	let left = el("div", "actCol");

	// the uncontested win's show takes the area: the winner's hand alone,
	// the button standing until the hand is shown and the next hand begins
	if(showable) {
		left.append(actionButton("Show cards", () => show(), "btnShow"));
		box.append(left);
		return;
	}

	// no controls to offer: the waiting / whose-turn hint lives in the status
	// line on the felt now, not in the card area's button row
	if(!legal) return;

	// the actions' column stands beside the hole cards, one card wide as
	// ever: Check *or* Call (the engine offers exactly one of the two, never
	// both) opens it, then — when the stack can raise — Raise, and Fold
	// closes the column. The raise component rides the area's right column:
	// the slider with its running caption, the pot-fraction presets, and All
	// in. All In only winds the slider to the top; the Raise button commits,
	// its face turning ALL IN once the slider rides the max. Short of a
	// raise range the component drops out and All In is a plain all-in call
	// in the column's place.
	if(legal.check) left.append(actionButton("Check", () => act("check"), "btnCheck"));
	if(legal.call) left.append(actionButton("Call " + legal.callAmount, () => act("call"), "btnCall"));

	let raiseBox = null;
	if(legal.raise) {
		// the street's opening wager level: the big blind preflop, nothing
		// after. While no wager rides above it, nothing has been bet yet and
		// this is the street's first bet — the caption and the commit
		// button's face read Bet; above it, Raise
		let openLevel = s.stage === 1 ? s.bb : 0,
			verb = s.players.every(p => p.wager <= openLevel) ? "Bet" : "Raise";

		let slider = document.createElement("input");
		slider.type = "range";
		slider.className = "raiseSlider";
		slider.min = legal.raiseTo;
		slider.max = legal.raiseMax;
		// the slider slides in increments the size of the current level's
		// big blind: drag and arrows step the wager by one bb from the
		// minimum, the top of the range the all-in it always reaches. A step
		// only binds user movement — the programmatic jumps (the presets'
		// clamped figures, All In's max) land where they land
		slider.step = s.bb;
		slider.value = legal.raiseTo;

		let label = el("span", "raiseLabel", verb + " to " + slider.value);

		// the commit button: the verb with the slider's amount in
		// parentheses — "Raise (150)", "Bet (50)" — and ALL IN at the top of
		// the range, the all-in intent, which the engine reads as the shove
		// it is
		let raiseBtn = actionButton(verb, () =>
			Number(slider.value) >= Number(slider.max) ? act("allin") : act("raise", Number(slider.value)),
			"btnRaise");

		// the caption and the button's face both follow the slider — the
		// amount rides the button's text; at the top of the range the button
		// also takes a pulse class so the CSS can flare it — bigger type,
		// pulsing gold — as the shove it is
		let syncRaise = () => {
			label.textContent = verb + " to " + slider.value;
			let allin = Number(slider.value) >= Number(slider.max);
			raiseBtn.textContent = allin ? "ALL IN" : verb + " (" + slider.value + ")";
			raiseBtn.classList.toggle("raiseAllin", allin);
		};
		slider.oninput = syncRaise;
		syncRaise(); // face the slider's starting value too, max included

		// quick-raise presets: half the pot, the pot, and double it — each
		// plus the call, kept within the legal range
		let setRaise = value => {
			slider.value = value;
			syncRaise();
		};
		let presetButton = (text, fraction) => {
			let b = el("button", "btnPreset", text);
			b.onclick = () => setRaise(clampRaise(Math.round(s.pot.total * fraction) + legal.callAmount, legal));
			return b;
		};

		// the raise component: the controls that decide how much goes in —
		// the slider, the presets, and All In — in one bordered unit. All In
		// never fires on its own; it sets the slider to the max and lets the
		// Raise button turn ALL IN and do the committing
		raiseBox = el("div", "raiseBox");
		let sliderRow = el("div", "btnRow sliderRow");
		sliderRow.append(label, slider);
		let presetRow = el("div", "btnRow");
		presetRow.append(presetButton("1/2 Pot", 0.5), presetButton("Pot", 1), presetButton("2x Pot", 2));
		let allin = el("button", "btnAllin", "All In");
		allin.onclick = () => setRaise(legal.raiseMax);
		raiseBox.append(sliderRow, presetRow, allin);

		left.append(raiseBtn);
	}
	else {
		left.append(actionButton("All In", () => act("allin"), "btnAllin"));
	}

	left.append(actionButton("Fold", () => act("fold"), "btnFold"));
	box.append(left);
	if(raiseBox) box.append(raiseBox);
}

// the game status line, a centred line above the board cards on the felt:
// what the table is doing — the waiting table's status and the dealer's
// start control, spectating, or whose turn it is. The hints stay exactly
// where they were semantically: only when there are no controls.
//
// The line keeps its row on the felt empty when the controls speak, never
// hiding itself: the felt's height (and its oval's curve) rides the turn,
// jumping the whole stack below on every action — the line holds its
// reserved height instead, so the felt stands still.
function renderStatus (s) {
	let legal = s && s.you && s.turn === STATE.playerId ? s.you.legal : null,
		showable = !!(s && s.status === "showdown" && s.you && s.you.showable),
		dealer = s && s.players.length ? s.players[s.button] : null,
		mine = !!(dealer && dealer.id === STATE.playerId),
		// the seats the start gate counts — the live ones: a sitting-out
		// seat draws no hand, so the gate (and the dealer's control) waits
		// with neither it nor the sitters behind it
		live = s ? s.players.filter(p => !p.away) : [],
		// the live seats the start waits for: held by the disconnect grace
		down = s && s.status === "waiting" ? live.filter(p => !p.connected).map(p => p.name) : [],
		sig = s ? [ s.status, s.turn || "",
			legal ? JSON.stringify(legal) : "", showable ? "show" : "", s.spectator ? "watch" : "",
			mine ? "dealer" : "", s.startsAt ? s.startsAt : "", down.join(",") ].join(":") : "none";

	if(sig === statusSig) return;
	statusSig = sig;

	let line = DOM.statusLine;
	line.innerHTML = "";
	if(!s) return;

	// the line speaks only when the controls have nothing to say — the action
	// row its own buttons, and the uncontested win its Show
	let speaks = !legal && !showable;

	// the watch's own state leads: a spectator's line reads the watch, not
	// the table's status — waiting or running alike
	if(speaks && s.spectator) {
		line.textContent = "Spectating…";
		return;
	}

	// the waiting table's status — and, for the dealer holding the gate, its
	// one control: start now, or let the grace period run. The gate is the
	// gate: the dealer's start waits with a held seat too, no Start control
	// the server would refuse by name, and the hint says what the table
	// waits for — the reconnect holding the seat, named, or the players.
	if(speaks && s.status === "waiting") {
		let autoStart = endsAt => {
			line.append(el("span", null, " auto-starts in "));
			line.append(countdownSpan(endsAt, "Time until the hand starts"));
		};
		if(mine && live.length >= 2 && !down.length) {
			let b = el("button", "btnQuiet", "Start hand");
			b.onclick = () => start();
			line.append(b);
			if(s.startsAt) autoStart(s.startsAt);
		}
		else {
			line.append(document.createTextNode(down.length
				? "Waiting for " + listJoin(down) + " to reconnect…"
				: "Waiting for players…"));
			if(live.length >= 2 && s.startsAt) autoStart(s.startsAt);
		}
		return;
	}

	line.textContent = speaks ? hintFor(s) : "";
}

function clampRaise (value, legal) {
	return Math.max(legal.raiseTo, Math.min(legal.raiseMax, value));
}

function actionButton (text, fn, cls) {
	let b = el("button", cls || null, text);
	b.onclick = () => {
		b.disabled = true;
		fn().then(ack => {
			// a rejected action leaves the state unchanged: let the player retry
			if(!ack || ack.ok === false) b.disabled = false;
		});
	};
	return b;
}

function hintFor (s) {
	if(s.status === "showdown") return "Next hand soon…";
	let actor = s.turn ? s.players.find(p => p.id === s.turn) : null;
	return actor ? actor.name + " to act…" : "";
}

function renderSeats (s) {
	let box = DOM.playerList;

	// the seat quadrant stands on its own above the chat: hidden entirely
	// while there is no table, up with the first snapshot
	box.hidden = !s;

	// the grid's column scheme follows the table's size: client.css picks
	// the shape per breakpoint off this stamp, and the render never has to
	// know the rules
	box.dataset.n = s ? s.players.length : "";

	if(!s) {
		seatEls.clear();
		box.innerHTML = "";
		return;
	}

	// my own box always leads the quadrant: the display order lifts my seat
	// to the front, while the snapshot's seat index rides with the player
	// unchanged — the dealer flag and the blind pills key off it, not off
	// the box's position. A spectator holds no seat here, and the order
	// stands as the snapshot has it.
	let order = s.players.map((p, idx) => ({ p: p, idx: idx })),
		me = order.findIndex(o => o.p.id === STATE.playerId);
	if(me > 0) order.unshift(order.splice(me, 1)[0]);

	let seen = new Set();
	order.forEach(({ p, idx }, slot) => {
		seen.add(p.id);
		let refs = seatEls.get(p.id);
		if(!refs) {
			refs = buildSeat();
			seatEls.set(p.id, refs);
		}
		updateSeat(refs, s, p, idx);
		// seat order, with the fewest moves: appendChild of a connected row
		// detaches and re-inserts it, restarting its card fade-in — an
		// unrelated render (the peek toggle, a log line) would flicker the
		// seats' small cards. A row already in its slot is left untouched.
		if(box.children[slot] !== refs.row) box.insertBefore(refs.row, box.children[slot] || null);
	});

	for(let [id, refs] of seatEls) {
		if(!seen.has(id)) {
			refs.row.remove();
			seatEls.delete(id);
		}
	}
}

function buildSeat () {
	// the seat box: the hole cards hold the left in their own column, and
	// all the data stacks to their right in the data column — identity,
	// money, status. The turn clock rides to the right of the name in the
	// head row, and the winner's title takes the head row's right end,
	// beside the blind pills; the status (folded, all in, offline) closes
	// the foot row — the way out lives in the header now.
	let row = el("div", "seat"),
		winner = el("span", "winnerFlag", "Winner"),
		cards = el("span", "seatCards"),
		data = el("div", "seatData"),
		head = el("div", "seatHead"),
		name = el("span", "seatName"),
		timer = el("span", "countdown seatTimer"),
		flag = el("span", "dealerFlag", "D"),
		blind = el("span", "blindFlag"),
		money = el("div", "seatMoney"),
		chips = el("span", "seatChips"),
		wager = el("span", "seatWager"),
		total = el("span", "seatTotal"),
		foot = el("div", "seatFoot"),
		status = el("span", "seatStatus");

	flag.hidden = true;
	flag.title = "Dealer button";
	winner.hidden = true;
	blind.hidden = true;
	timer.hidden = true;
	timer.setAttribute("role", "timer");
	timer.setAttribute("aria-label", "Time left to act");

	head.append(flag, name, timer, blind, winner);
	money.append(chips, wager, total);
	foot.append(status);
	data.append(head, money, foot);
	row.append(cards, data);
	return { row: row, head: head, name: name, timer: timer, flag: flag, winner: winner, blind: blind, chips: chips, wager: wager, total: total, data: data, foot: foot, status: status, cards: cards, cardSig: null };
}

// seat indices posting the blinds, mirroring Table.blinds() in poker.js: the
// seats that will actually play post — a sitting-out seat posts none, and one
// live seat posts none. Two live seats keep the heads-up shape when the button
// itself is live; otherwise the blinds post to the first two live seats left
// of the button
function blindSeats (s) {
	let players = s.players,
		len = players.length,
		live = players.filter(p => !p.away);
	if(live.length < 2) return null;

	if(live.length === 2 && !players[s.button].away) {
		return { sb: s.button, bb: players.findIndex((p, i) => i !== s.button && !p.away) };
	}

	let order = [];
	for(let step = 1; step <= len && order.length < 2; step++) {
		let p = players[(s.button + step) % len];
		if(!p.away) order.push(p);
	}
	return { sb: players.indexOf(order[0]), bb: players.indexOf(order[1]) };
}

function updateSeat (refs, s, p, idx) {
	refs.name.textContent = p.name + (p.id === STATE.playerId ? " (you)" : "");
	refs.name.title = p.name; // the box ellipsizes long names; the title carries them
	refs.flag.hidden = idx !== s.button;

	// the blind pill marks the seats posting SB/BB (shown while waiting too:
	// it is where the blinds go when the next hand starts)
	let blinds = blindSeats(s),
		which = blinds && idx === blinds.sb ? "sb" : blinds && idx === blinds.bb ? "bb" : null;
	refs.blind.hidden = !which;
	if(which) {
		refs.blind.textContent = which.toUpperCase();
		refs.blind.className = "blindFlag " + which;
		refs.blind.title = which === "sb" ? "Small blind" : "Big blind";
	}

	refs.chips.textContent = p.chips;
	refs.wager.textContent = p.wager ? "bet " + p.wager : "";
	// the hand total joins the street wager only once the two differ
	refs.total.textContent = p.total && p.total !== p.wager ? "tot " + p.total : "";

	// the winner's box lights from the result until the round resets: the
	// result's round matches the snapshot's only while it is the live one —
	// nextRound ages it out, beginHand clears it
	let wins = !!(s.result && s.result.round === s.round && Array.isArray(s.result.winners) && s.result.winners.includes(p.name));
	refs.winner.hidden = !wins;

	// the dealer's only mark is the D disc above (it keys off s.button on
	// its own): the box itself carries no dealer class, the button never
	// restyling the seat
	let cls = "seat";
	if(p.id === STATE.playerId) cls += " you";
	if(p.folded) cls += " folded";
	if(p.allIn) cls += " allin";
	if(p.away) cls += " away";
	if(!p.connected) cls += " offline";
	if(s.turn === p.id) cls += " turn";
	if(wins) cls += " winner";
	refs.row.className = cls;

	refs.status.textContent = "";
	if(p.folded) refs.status.append("folded");
	else if(p.allIn) refs.status.append("ALL IN");
	else if(p.away) refs.status.append("sitting out");
	else if(!p.connected) refs.status.append("offline");

	// the turn clock rides to the right of the name: one span per seat,
	// hidden for every but the actor, ticking in place via renderTimers
	let clock = s.turn === p.id && s.turnEndsAt ? s.turnEndsAt : null;
	refs.timer.hidden = !clock;
	if(clock) refs.timer.dataset.countdown = clientTime(clock);

	// hole cards: revealed at showdown, backs while the hand is live — and
	// never for a sitting-out seat, which draws none
	let cardSig = s.status === "showdown" && p.hand && p.hand.length === 2 ? p.hand.join(",")
		: s.status === "inhand" && !p.folded && !p.away && p.id !== STATE.playerId ? "backs"
		: "";
	if(cardSig !== refs.cardSig) {
		refs.cardSig = cardSig;
		refs.cards.innerHTML = "";
		if(cardSig === "backs") {
			refs.cards.append(cardImg(BACK, "tinyCard"), cardImg(BACK, "tinyCard"));
		}
		else if(cardSig) {
			for(let card of cardSig.split(",")) refs.cards.appendChild(cardImg(card, "tinyCard"));
		}
	}
}

function renderBoard (s) {
	let sig = s ? s.stage + ":" + s.board.join(",") : "";
	if(sig === boardSig) return;
	boardSig = sig;

	DOM.gameCards.innerHTML = "";
	if(s) for(let card of s.board) DOM.gameCards.appendChild(cardImg(card));
}

function renderPot (s) {
	let visible = !!(s && (s.pot.total || s.pot.inFront));
	DOM.pot.textContent = visible
		? "Pot " + s.pot.total + (s.pot.inFront ? "  ·  " + s.pot.inFront + " in front" : "")
		: "";
	DOM.pot.hidden = !visible;
	// the plaque pops every time the pot grows: the class comes off, the
	// reflow re-arms the animation, and it goes back on. The first sighting
	// of a pot (a hand's blinds, or a reconnect onto a running one) does not
	// pop — only growth against a pot this page has already seen
	let total = visible ? s.pot.total : null;
	if(total !== null && lastPotTotal !== null && total > lastPotTotal) {
		DOM.pot.classList.remove("potPop");
		void DOM.pot.offsetWidth;
		DOM.pot.classList.add("potPop");
	}
	lastPotTotal = total;
}

function renderHand (s) {
	let you = s && s.you,
		face = !!(you && you.hand && (STATE.peek || s.status === "showdown")),
		cards = you && you.hand ? you.hand.join(",") : "",
		sig = cards + "|" + face;
	if(sig === handSig) return;

	// the peek toggle on the same hand: the cards turn over in place —
	// their faces swap and each flips into view, no teardown and no re-fetch,
	// so the old flicker of blanked-and-recreated images is gone. A new hand
	// (or the hand going away) still rebuilds and fades in as ever.
	let flip = cards === handCards && DOM.playerCards.children.length > 0;
	handSig = sig;
	handCards = cards;

	if(!flip) {
		DOM.playerCards.innerHTML = "";
		if(you && you.hand) {
			for(let card of you.hand) DOM.playerCards.appendChild(cardImg(face ? card : BACK));
		}
		return;
	}

	[ ...DOM.playerCards.children ].forEach((img, i) => {
		let card = face ? you.hand[i] : BACK;
		img.src = "images/" + card + ".svg";
		img.alt = card;
		img.className = "fade-in-image" + (card === BACK ? " cardBack" : "");
		img.classList.remove("cardFlip");
		void img.offsetWidth;   // re-arm the flip for a rapid second toggle
		img.classList.add("cardFlip");
	});
}

// the game log pane: the table's own history — streets, actions, results,
// joins — newest first, kind classes carrying the colour. The chat lines
// ride STATE.chat's own feed, drawn beside it.
function renderLog () {
	let first = STATE.log[0],
		last = STATE.log[STATE.log.length - 1],
		sig = STATE.log.length + ":" + (first ? first.at : "") + ":" + (last ? last.at + last.text : "");
	if(sig === logSig) return;
	logSig = sig;

	DOM.messages.innerHTML = "";
	for(let e of [ ...STATE.log ].reverse()) {
		DOM.messages.appendChild(el("p", KIND_CLASS[e.kind] || "", e.text));
	}
}

// the chat pane: the table's talk, newest first — its own feed, so the
// game log's cap never evicts it. Each line wears its speaker's own
// colour — the name (the text up to the ": " the server's chat lines
// carry) is handed a hue the first time its speaker speaks, stepped by
// the golden angle so every name lands as far from the last on the
// wheel as the ring allows: no hashing, no two users colliding on one
// hue, each keeping one bright, distinct colour across the feed on the
// black windows for the session. A line without a speaker (a system
// oddity) keeps the plain chat green.
let chatHues = new Map();

function chatColor (name) {
	let h = chatHues.get(name);
	if(h === undefined) {
		h = Math.round(chatHues.size * 137.508) % 360;
		chatHues.set(name, h);
	}
	return "hsl(" + h + ", 65%, 72%)";
}

function renderChat () {
	let first = STATE.chat[0],
		last = STATE.chat[STATE.chat.length - 1],
		sig = STATE.chat.length + ":" + (first ? first.at : "") + ":" + (last ? last.at + last.text : "");
	if(sig === chatSig) return;
	chatSig = sig;

	DOM.chatLog.innerHTML = "";
	for(let e of [ ...STATE.chat ].reverse()) {
		let line = DOM.chatLog.appendChild(el("p", KIND_CLASS[e.kind] || "logChat", e.text)),
			sep = e.text.indexOf(": ");
		if(sep > 0) line.style.color = chatColor(e.text.slice(0, sep));
	}
}