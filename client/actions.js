// client/actions.js — the socket: server events in, user intents out.
//
// The client never advances the game directly: every intent goes through an
// emit, and ack failures surface as log errors.

import { STATE, applyState, applyEvent, applyError, applyConnection, applyHello, applyTables, clearSeat } from "./state.js";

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
		send(item.msg, item.payload).then(item.resolve);
	}
}

// the queue dies with the seat: an explicit leave, a replaced window, a
// vanished table — the buffered intents were bound to what just went
export function clearPending () {
	let queued = pending;
	pending = [];
	for(let item of queued) item.resolve({ ok: false, code: "cleared", message: "the intent went with the table" });
}

socket.on("connect", () => {
	applyConnection(true);
	// the lobby registry arrives on connect and with every table change —
	// the connect's own answer is the ack, not a broadcast: a page loaded
	// onto a running server must see its tables without waiting for the
	// next join, leave, or status change to push one
	emit("listTables", {}).then(ack => {
		if(ack && ack.ok) applyTables(ack.tables);
	});
	// a stored identity resumes its seat automatically; the buffered
	// intents ride along behind it — a refused resume would refuse them
	// not-seated all the same, so they are dropped instead
	if(STATE.playerId && STATE.playerName) join().then(ack => {
		if(ack && ack.ok) flushPending();
		else pending = [];
	});
	else flushPending();
});

socket.on("disconnect", () => applyConnection(false));
socket.on("state", s => applyState(s));
socket.on("tables", tables => applyTables(tables));
socket.on("event", e => applyEvent(e));
socket.on("error", e => applyError(e));
socket.on("hello", hello => {
	// the server restarted underneath this page — new CSS/JS is out there:
	// reload so the page wears the new build (the stored identity resumes
	// the seat on the fresh page's reconnect). The hello's clock also sets
	// the countdown offset (applyHello).
	if(applyHello(hello.version, hello.now)) location.reload();
});

function emit (msg, payload) {
	return new Promise(resolve => socket.emit(msg, payload, ack => resolve(ack)));
}

// the wire itself: one emit, the ack failure logged once (the server
// answers acked failures through the ack alone)
function send (msg, payload) {
	return emit(msg, payload).then(ack => {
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

export function join () {
	let payload = {
		playerId: STATE.playerId,
		name: STATE.playerName,
		tableName: STATE.tableName || undefined
	};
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
		}
		// a refused password forgets the remembered one — the table's word
		// has changed, and the next lobby click asks for it anew
		else if(ack && ack.code === "bad-password") delete STATE.tablePasswords[STATE.tableName];
		return ack;
	});
}

export function leave () {
	return intent("leave", {}).then(ack => {
		if(!ack || ack.ok !== false) clearSeat();
		return ack;
	});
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