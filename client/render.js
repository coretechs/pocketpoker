// client/render.js — render(state): redraws the page from the snapshot.
//
// No game logic lives here: everything drawn is derived from STATE, and user
// intents are forwarded to actions.js. Sections re-render in place, keyed by
// player id, and only when their content signature changes.

import { STATE, togglePeek } from "./state.js";
import { join, leave, chat } from "./actions.js";

const DOM = {
	playerName: document.getElementById("playerName"),
	playerInput: document.getElementById("playerInput"),
	tableName: document.getElementById("tableName"),
	tableInput: document.getElementById("tableInput"),
	join: document.getElementById("join"),
	leave: document.getElementById("leave"),
	dealerButtons: document.getElementById("dealerButtons"),
	gameCards: document.getElementById("gameCards"),
	pot: document.getElementById("pot"),
	playerCards: document.getElementById("playerCards"),
	playerButtons: document.getElementById("playerButtons"),
	playerList: document.getElementById("playerList"),
	chatRow: document.getElementById("chatRow"),
	chatInput: document.getElementById("chatInput"),
	chatSend: document.getElementById("chatSend"),
	messages: document.getElementById("messages")
};

const BACK = "b1fv";
const KIND_CLASS = {
	error: "logError", result: "logResult", chat: "logChat", action: "logAction",
	street: "logStreet", hand: "logHand", join: "logJoin", leave: "logLeave"
};

const seatEls = new Map(); // player id → row element refs
let boardSig = "", handSig = "", logSig = "";

function el (tag, cls, text) {
	let e = document.createElement(tag);
	if(cls) e.className = cls;
	if(text !== undefined) e.textContent = text;
	return e;
}

function cardImg (card, cls) {
	let img = document.createElement("img");
	img.className = "fade-in-image" + (cls ? " " + cls : "");
	img.src = "images/" + card + ".png";
	img.alt = card;
	return img;
}

export function initDom () {
	DOM.join.onclick = () => {
		STATE.playerName = DOM.playerInput.value.trim();
		STATE.tableName = DOM.tableInput.value.trim();
		if(STATE.playerName) join();
		else DOM.playerInput.focus();
	};

	DOM.playerInput.onkeydown = e => { if(e.key === "Enter") DOM.join.click(); };
	DOM.leave.onclick = () => leave();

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

	DOM.playerInput.value = STATE.playerName;
	DOM.tableInput.value = STATE.tableName;
}

export function render () {
	let s = STATE.snapshot;
	renderHeader(s);
	renderSeats(s);
	renderBoard(s);
	renderPot(s);
	renderHand(s);
	renderLog();
}

// ticks the countdown labels between full renders
export function renderTimers () {
	let now = Date.now();
	for(let e of document.querySelectorAll("[data-countdown]")) {
		e.textContent = Math.max(0, Math.ceil((Number(e.dataset.countdown) - now) / 1000)) + "s";
	}
}

function renderHeader (s) {
	let seated = !!s;
	DOM.playerInput.hidden = seated;
	DOM.tableInput.hidden = seated;
	DOM.join.hidden = seated;
	DOM.leave.hidden = !seated;
	DOM.chatRow.hidden = !seated;
	DOM.playerName.textContent = seated ? STATE.playerName : "";
	DOM.tableName.textContent = seated ? s.table : "";
}

function renderSeats (s) {
	let box = DOM.playerList;

	if(!s) {
		seatEls.clear();
		box.innerHTML = "";
		return;
	}

	let seen = new Set();
	s.players.forEach((p, idx) => {
		seen.add(p.id);
		let refs = seatEls.get(p.id);
		if(!refs) {
			refs = buildSeat();
			seatEls.set(p.id, refs);
		}
		updateSeat(refs, s, p, idx);
		box.appendChild(refs.row); // keeps seat order; moves existing nodes
	});

	for(let [id, refs] of seatEls) {
		if(!seen.has(id)) {
			refs.row.remove();
			seatEls.delete(id);
		}
	}
}

function buildSeat () {
	let row = el("div", "seat"),
		name = el("span", "seatName"),
		flag = el("span", "dealerFlag", " D"),
		chips = el("span", "seatChips"),
		wager = el("span", "seatWager"),
		status = el("span", "seatStatus"),
		cards = el("span", "seatCards");

	flag.hidden = true;
	row.append(name, flag, chips, wager, status, cards);
	return { row: row, name: name, flag: flag, chips: chips, wager: wager, status: status, cards: cards };
}

function updateSeat (refs, s, p, idx) {
	refs.name.textContent = p.name + (p.id === STATE.playerId ? " (you)" : "");
	refs.flag.hidden = idx !== s.button;
	refs.chips.textContent = p.chips;
	refs.wager.textContent = p.wager ? "bet " + p.wager : "";

	let cls = "seat";
	if(p.id === STATE.playerId) cls += " you";
	if(idx === s.button) cls += " dealer";
	if(p.folded) cls += " folded";
	if(p.allIn) cls += " allin";
	if(!p.connected) cls += " offline";
	if(s.turn === p.id) cls += " turn";
	refs.row.className = cls;
	refs.row.dataset.seat = idx;

	refs.status.textContent = "";
	if(p.folded) refs.status.append("folded");
	else if(p.allIn) refs.status.append("ALL IN");
	else if(!p.connected) refs.status.append("offline");
	else if(s.turn === p.id && s.turnEndsAt) {
		let cd = el("span", "countdown");
		cd.dataset.countdown = s.turnEndsAt;
		refs.status.append(cd);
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
	DOM.pot.textContent = "";
	DOM.pot.hidden = !s || (!s.pot.total && !s.pot.inFront);
	if(s && (s.pot.total || s.pot.inFront)) {
		DOM.pot.textContent = "Pot " + s.pot.total + (s.pot.inFront ? "  ·  " + s.pot.inFront + " in front" : "");
	}
}

function renderHand (s) {
	let you = s && s.you,
		face = !!(you && you.hand && (STATE.peek || s.status === "showdown")),
		sig = you && you.hand ? you.hand.join(",") + "|" + face : "";
	if(sig === handSig) return;
	handSig = sig;

	DOM.playerCards.innerHTML = "";
	if(you && you.hand) {
		for(let card of you.hand) DOM.playerCards.appendChild(cardImg(face ? card : BACK));
	}
}

function renderLog () {
	let first = STATE.log[0],
		last = STATE.log[STATE.log.length - 1],
		sig = STATE.log.length + ":" + (first ? first.at : "") + ":" + (last ? last.at + last.text : "");
	if(sig === logSig) return;
	logSig = sig;

	DOM.messages.innerHTML = "";
	for(let e of [ ...STATE.log ].reverse()) {
		DOM.messages.appendChild(el("p", "log " + (KIND_CLASS[e.kind] || ""), e.text));
	}
}