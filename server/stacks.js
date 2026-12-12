// server/stacks.js — chip-stack persistence across server restarts.
//
// A flat { playerId: chips } JSON map on disk. The store loads once at boot;
// the lobby records settled stacks (between hands) and flushes them with a
// synchronous write. A missing or corrupted file just starts empty.

"use strict";

const fs = require("node:fs");

const START_CHIPS = 1000;

function validStack (value) {
	return typeof value === "number" && isFinite(value) && value >= 0;
}

class StackStore {
	constructor (filePath = "./stacks.json") {
		this.filePath = filePath;
		this.stacks = new Map();
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty registry
	load () {
		this.stacks.clear();
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch(e) {
			return; // no file yet: everyone starts fresh
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch(e) {
			return; // corrupted file: start empty, the next save rewrites it
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		for(let [ id, chips ] of Object.entries(data)) {
			if(id && validStack(chips)) this.stacks.set(id, chips);
		}
	}

	get (playerId) {
		return this.stacks.get(playerId);
	}

	// record a settled stack; only a real change dirties the file
	set (playerId, chips) {
		if(!playerId || !validStack(chips)) return false;
		if(this.stacks.get(playerId) === chips) return false;
		this.stacks.set(playerId, chips);
		this.dirty = true;
		return true;
	}

	// synchronous flush: the file is small and writes happen between hands
	save () {
		if(!this.dirty) return false;
		let data = {};
		for(let [ id, chips ] of this.stacks) data[id] = chips;
		fs.writeFileSync(this.filePath, JSON.stringify(data, null, "\t") + "\n");
		this.dirty = false;
		return true;
	}
}

module.exports = { StackStore: StackStore, START_CHIPS: START_CHIPS };