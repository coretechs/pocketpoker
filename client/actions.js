// client/actions.js — the socket: server events in, user intents out.
//
// The client never advances the game directly: every intent goes through an
// emit, and ack failures surface as log errors.

import { STATE, applyState, applyEvent, applyError, applyConnection, applyHello, applyTables, applyPlayers, applyBank, clearSeat, clearIdentity } from "./state.js";

const socket = io(window.location.origin, { autoConnect: true });

// the intents buffered while the socket is down. socket.io-client's own
// buffer flushes on reconnect *before* the "connect" event fires, so a
// flushed action would hit the new socket while the session is still
// bound to the old socket id: me() misses, the action fails not-seated,
// and it is lost. Gating here keeps the intents out of that buffer —
// they wait in this queue and replay once the resume join has re-bound
// the session to the live socket.
//
// Each queued intent carries the state it was issued against (tagOf):
// the reconnect can carry it past its moment — the hand it meant may
// have dealt, run, and moved on — so the flush checks the tag against
// the resumed snapshot and drops what no longer matches, rather than
// firing a stale fold into the hand that followed.
let pending = [];

// the state a queued intent was issued against. `leave` carries no tag —
// it rides whatever the resume lands on; `away` and `chat` are table-
// bound; `start`, `show`, and an action are bound to the hand (an action,
// to the turn) as well.
function tagOf (msg) {
	let s = STATE.snapshot,
		tag = { table: STATE.tableName || "" };
	if(msg === "action" || msg === "start" || msg === "show") tag.round = s ? s.round : null;
	if(msg === "action") tag.turn = s ? s.turn : null;
	return tag;
}

// the tag no longer matches the resumed state: the intent's moment passed
function staleTag (tag) {
	let s = STATE.snapshot;
	if(tag.table && STATE.tableName !== tag.table) return true;
	if(tag.round !== undefined && (!s || s.round !== tag.round)) return true;
	if(tag.turn !== undefined && (!s || s.turn !== tag.turn)) return true;
	return false;
}

function flushPending () {
	let queued = pending;
	pending = [];
	for(let item of queued) {
		// a stale intent resolves instead of riding: its button would
		// otherwise sit disabled on an ack that never comes
		if(item.tag && staleTag(item.tag)) {
			item.resolve({ ok: false, code: "stale", message: "the moment passed while the socket was down" });
			continue;
		}
		// the tag rides the replay: an ack lost to another outage must
		// re-queue against the moment the intent was issued for, not a
		// recomputed one
		send(item.msg, item.payload, item.tag).then(item.resolve);
	}
}

// the queue dies with the seat: an explicit leave, a replaced window, a
// vanished table — the buffered intents were bound to what just went
export function clearPending () {
	let queued = pending;
	pending = [];
	for(let item of queued) item.resolve({ ok: false, code: "cleared", message: "the intent went with the table" });
}

// the ack's id: the pair's derived account id. The server mints it on every
// join and browse and stores nothing; the client remembers it as its
// self-lookup key (the snapshot's own seat rows key on it)
function keepId (ack) {
	if(ack && ack.id) {
		STATE.playerId = ack.id;
		localStorage.setItem("playerId", ack.id);
	}
}

// the lobby browse: the pair rides the payload when the page holds it (the
// anonymous browse answers nulls), and the ack's tables, players, bank, and
// id land. The connect's own answer and the gate's answer both ride it — the
// gate's re-browse lands the grant's figure and the id before the first
// table pick
export function browse () {
	let payload = {};
	if(STATE.playerName) payload.name = STATE.playerName;
	if(STATE.playerPassword) payload.accountPassword = STATE.playerPassword;
	return emit("listTables", payload).then(ack => {
		if(ack && ack.ok) {
			applyTables(ack.tables);
			applyPlayers(ack.players);
			// the bank's figure rides the browse's own ack — the lobby's line
			// reads its money from here, and from the join's and the leave's
			applyBank(ack.bank);
			keepId(ack);
		}
		return ack;
	});
}

socket.on("connect", () => {
	applyConnection(true);
	// the lobby registry — and the connected players beside it — arrive on
	// connect and with every table change: the connect's own answer is the
	// ack, not a broadcast, so a page loaded onto a running server must see
	// its tables without waiting for the next join, leave, or status change
	// to push one. A first visit's connect-browse is anonymous (no pair yet):
	// the gate's answer re-browses with the pair once it lands
	browse();
	// a stored pair mid-table resumes its seat automatically — the name
	// and the table both stored. The login's pair alone waits in the lobby
	// for the table pick, so a reload after a Leave lands on the lobby
	// rather than on a rebuy at the home table. The buffered intents ride
	// along behind the resume — a refused resume would refuse them
	// not-seated all the same, so they are dropped instead
	if(STATE.playerName && STATE.playerPassword && STATE.tableName) join().then(ack => {
		if(ack && ack.ok) flushPending();
		else pending = [];
	});
	else flushPending();
});

socket.on("disconnect", () => applyConnection(false));
socket.on("state", s => applyState(s));
socket.on("tables", tables => applyTables(tables));
socket.on("players", players => applyPlayers(players));
socket.on("event", e => applyEvent(e));
socket.on("error", e => applyError(e));
socket.on("hello", hello => {
	// the server restarted underneath this page — new CSS/JS is out there:
	// reload so the page wears the new build (the stored identity resumes
	// the seat on the fresh page's reconnect). The hello's clock also sets
	// the countdown offset (applyHello).
	if(applyHello(hello.version, hello.now)) location.reload();
});

// the ack's deadline: socket.io-client's acks carry no timeout of their
// own, so an emit whose connection dies before the ack lands would hang
// its promise forever — the queue item spliced out of `pending` lost with
// it, and the action's button (its re-enable rides the ack) left disabled
// until the next render happens to rebuild it
export const ACK_TIMEOUT_MS = 5000;

// the wire: one emit under the ack timeout. At the deadline the intent
// settles either way — down, it re-queues for the reconnect (its tag and
// its promise ride along, so the flush replays it behind the resume); up,
// a synthetic failure answers, so the caller never waits on a ghost. A
// late ack after the re-queue is swallowed.
function emit (msg, payload, tag) {
	return new Promise(resolve => {
		let settled = false;
		let timer = setTimeout(() => {
			if(settled) return;
			settled = true;
			if(!STATE.socketConnected) pending.push({ msg: msg, payload: payload, resolve: resolve, tag: tag || tagOf(msg) });
			else resolve({ ok: false, code: "timeout", message: "the server did not answer in time" });
		}, ACK_TIMEOUT_MS);
		socket.emit(msg, payload, ack => {
			clearTimeout(timer);
			if(settled) return;
			settled = true;
			resolve(ack);
		});
	});
}

// the wire itself: one emit, the ack failure logged once (the server
// answers acked failures through the ack alone)
function send (msg, payload, tag) {
	return emit(msg, payload, tag).then(ack => {
		if(ack && ack.ok === false) applyError({ message: ack.message || ack.code });
		return ack;
	});
}

async function intent (msg, payload) {
	// down: the intent waits for the reconnect instead of riding the
	// socket's own (reordered) buffer
	if(!STATE.socketConnected) {
		return new Promise(resolve => pending.push({ msg: msg, payload: payload, resolve: resolve, tag: tagOf(msg) }));
	}
	return send(msg, payload);
}

// the join: the held pair, the picked table, and — when the lobby's prompt
// filled it (render's enterTableFromLobby) — the fresh seat's buy-in, the
// chips chosen to ride from the bank. The server is the clamp: an ask above
// the balance seats the balance. The resume's own call (the connect's) asks
// nothing: a held seat keeps its stack, and the seat's re-buy answers to the
// bank's default
export function join (buyIn) {
	let payload = {
		name: STATE.playerName,
		accountPassword: STATE.playerPassword,
		tableName: STATE.tableName || undefined
	};
	if(typeof buyIn === "number") payload.chips = buyIn;
	if(STATE.spectator) payload.spectator = true;
	// the locked table's password rides the payload when this page knows it
	// (the lobby's join prompt fills the entry); the server gates fresh joins
	// with it and lets the bound session's resume through without
	let password = STATE.tablePasswords[STATE.tableName];
	if(password) payload.password = password;

	return intent("join", payload).then(ack => {
		if(ack && ack.ok) {
			localStorage.setItem("playerName", STATE.playerName);
			localStorage.setItem("tableName", STATE.tableName);
			// the spectator flag rides along so a reload resumes the watch
			if(STATE.spectator) localStorage.setItem("spectator", "1");
			else localStorage.removeItem("spectator");
			keepId(ack);
			// the bank's figure after the join's movements: the buy-in's
			// debit (or the grant's) already landed server-side
			applyBank(ack.bank);
		}
		// a refused password forgets the remembered one — the table's word
		// has changed, and the next lobby click asks for it anew
		else if(ack && ack.code === "bad-password") delete STATE.tablePasswords[STATE.tableName];
		return ack;
	});
}

export function leave () {
	return intent("leave", {}).then(ack => {
		if(!ack || ack.ok !== false) {
			applyBank(ack && ack.bank);
			clearSeat();
		}
		return ack;
	});
}

// the sign-out: the login goes — the gate rises over an empty prompt — and
// the seat goes with it. At a table and connected, the leave stands the
// player up now (its server-side session dies with the leave, so the
// logged-out page leaves no ghost on the players' column); offline, the
// seat's disconnect grace carries it, as it does any dropped window, and a
// re-login within the grace resumes it. The id leaves with the pair: the
// account and the browser's key are one now.
export function logOut () {
	let atTable = !!STATE.snapshot || !!STATE.tableName,
		online = STATE.socketConnected;
	clearIdentity();
	if(atTable && online) leave();
}

export function start () {
	return intent("start", {});
}

export function act (type, to) {
	return intent("action", to === undefined ? { type: type } : { type: type, to: to });
}

// the uncontested win's show: the winner puts their hand up for the table
export function show () {
	return intent("show", {});
}

// the sit-out toggle: out of the rounds or back in — the seat, the chips,
// and the session all stay; mid-hand the fold rides with the toggle out
export function setAway (away) {
	return intent("away", { away: away });
}

export function chat (text) {
	return intent("chat", { text: text });
}