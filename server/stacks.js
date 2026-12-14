// server/stacks.js — chip-stack persistence across server restarts.
//
// A flat { playerId: chips } JSON map on disk. The store loads once at boot;
// the lobby records settled stacks (between hands) and a leaver's cash-out
// stack (when they stand), flushing with a synchronous write. A missing or
// corrupted file just starts empty. The admin's stacks browser rides on
// list()/set()/del(): every settled stack, edited or cleared in place — and
// clear() wipes the whole file for the admin's reset-all.

const fs = require("node:fs");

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
		catch {
			return; // no file yet: everyone starts fresh
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the
			// ghosts are gone, so say so rather than lose them in silence
			console.warn("[stacks] " + this.filePath + " is unreadable — starting with empty stacks");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		for(let [ id, chips ] of Object.entries(data)) {
			if(id && validStack(chips)) this.stacks.set(id, chips);
		}
	}

	get (playerId) {
		return this.stacks.get(playerId);
	}

	// every settled stack as { id, chips } pairs, sorted by id: the admin's
	// view over the file, ghosts and all
	list () {
		return [ ...this.stacks.entries() ]
			.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
			.map(([ id, chips ]) => ({ id: id, chips: chips }));
	}

	// record a settled stack; only a real change dirties the file
	set (playerId, chips) {
		if(!playerId || !validStack(chips)) return false;
		if(this.stacks.get(playerId) === chips) return false;
		this.stacks.set(playerId, chips);
		this.dirty = true;
		return true;
	}

	// remove an entry — a ghost stack cleared, or a settled value wiped;
	// only a real removal dirties the file
	del (playerId) {
		if(!this.stacks.has(playerId)) return false;
		this.stacks.delete(playerId);
		this.dirty = true;
		return true;
	}

	// wipe every entry at once — the admin's reset-all: ghosts and live
	// stacks alike go; only a real wipe dirties the file
	clear () {
		if(!this.stacks.size) return false;
		this.stacks.clear();
		this.dirty = true;
		return true;
	}

	// synchronous flush: the file is small and writes happen between hands.
	// The write lands on a side file and reaches the path by rename, so a
	// crash mid-write costs the flush and not the file — a torn stacks.json
	// would load empty, and the next settle would rewrite it over the
	// ghosts, minting every lost stack back to a buy-in
	save () {
		if(!this.dirty) return false;
		let data = {};
		for(let [ id, chips ] of this.stacks) data[id] = chips;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(data, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { StackStore: StackStore };