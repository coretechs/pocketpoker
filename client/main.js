// client/main.js — entry point: identity, subscriptions, timers.
//
// The identity (name, password, table, spectator flag) lives in
// localStorage: it survives tabs, windows, and restarts, so the player is one
// player everywhere — the stacks re-buy at every join. The pair is the login:
// the gate in render.js asks the name and its password on the first visit and
// stores both, and every visit after opens straight through. The id the pair
// derives rides playerId storage — the server mints it on the ack, the boot
// only reads. Two windows of one browser therefore share the id — the second
// join replaces the first socket.

import { STATE, onChange } from "./state.js";
import { initDom, render, renderTimers } from "./render.js";

function init () {
	STATE.playerId = localStorage.getItem("playerId") || "";
	STATE.playerName = localStorage.getItem("playerName") || "";
	STATE.playerPassword = localStorage.getItem("playerPassword") || "";
	STATE.tableName = localStorage.getItem("tableName") || "";
	STATE.spectator = localStorage.getItem("spectator") === "1";

	initDom();
	onChange(render);
	render();

	setInterval(renderTimers, 500);
}

init();