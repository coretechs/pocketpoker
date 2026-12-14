// client/main.js — entry point: identity, subscriptions, timers.
//
// The identity (playerId, name, pin, table, spectator flag) lives in
// localStorage: it survives tabs, windows, and restarts, so the player is one
// player everywhere — the stacks re-buy at every join. The name is the
// login: the gate in render.js asks the name and its four-digit PIN on the
// first visit and stores both, and every visit after opens straight through.
// Two windows of one browser therefore share the playerId — the second join
// replaces the first socket.

import { STATE, onChange } from "./state.js";
import { initDom, render, renderTimers } from "./render.js";

function newId () {
	// crypto.randomUUID needs a secure context; fall back for plain-LAN http
	return window.crypto && crypto.randomUUID ?
		crypto.randomUUID() :
		"id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function init () {
	STATE.playerId = localStorage.getItem("playerId") || newId();
	localStorage.setItem("playerId", STATE.playerId);
	STATE.playerName = localStorage.getItem("playerName") || "";
	STATE.playerPin = localStorage.getItem("playerPin") || "";
	STATE.tableName = localStorage.getItem("tableName") || "";
	STATE.spectator = localStorage.getItem("spectator") === "1";

	initDom();
	onChange(render);
	render();

	setInterval(renderTimers, 500);
}

init();