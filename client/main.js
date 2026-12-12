// client/main.js — entry point: identity, subscriptions, timers.

import { STATE, onChange } from "./state.js";
import { initDom, render, renderTimers } from "./render.js";

function newId () {
	// crypto.randomUUID needs a secure context; fall back for plain-LAN http
	return window.crypto && crypto.randomUUID ?
		crypto.randomUUID() :
		"id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function init () {
	STATE.playerId = sessionStorage.getItem("playerId") || newId();
	sessionStorage.setItem("playerId", STATE.playerId);
	STATE.playerName = sessionStorage.getItem("playerName") || "";
	STATE.tableName = sessionStorage.getItem("tableName") || "";
	STATE.spectator = sessionStorage.getItem("spectator") === "1";

	initDom();
	onChange(render);
	render();

	setInterval(renderTimers, 500);
}

init();