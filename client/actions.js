// client/actions.js — the socket: server events in, user intents out.
//
// The client never advances the game directly: every intent goes through an
// emit, and ack failures surface as log errors.

import { STATE, applyState, applyEvent, applyError, applyConnection, clearSeat } from "./state.js";

const socket = io(window.location.origin, { autoConnect: true });

socket.on("connect", () => {
	applyConnection(true);
	// a stored identity resumes its seat automatically
	if(STATE.playerId && STATE.playerName) join();
});

socket.on("disconnect", () => applyConnection(false));
socket.on("state", s => applyState(s));
socket.on("event", e => applyEvent(e));
socket.on("error", e => applyError(e));

function emit (msg, payload) {
	return new Promise(resolve => socket.emit(msg, payload, ack => resolve(ack)));
}

async function intent (msg, payload) {
	let ack = await emit(msg, payload);
	if(ack && ack.ok === false) applyError({ message: ack.message || ack.code });
	return ack;
}

export function join () {
	return intent("join", {
		playerId: STATE.playerId,
		name: STATE.playerName,
		tableName: STATE.tableName || undefined
	}).then(ack => {
		if(ack && ack.ok) {
			sessionStorage.setItem("playerName", STATE.playerName);
			sessionStorage.setItem("tableName", STATE.tableName);
		}
		return ack;
	});
}

export function leave () {
	return intent("leave", {}).then(ack => {
		if(!ack || ack.ok !== false) clearSeat();
		return ack;
	});
}

export function sit (seat) {
	return intent("sit", { seat: seat });
}

export function start () {
	return intent("start", {});
}

export function act (type, to) {
	return intent("action", to === undefined ? { type: type } : { type: type, to: to });
}

export function chat (text) {
	return intent("chat", { text: text });
}