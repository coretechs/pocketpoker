// server/stacks.js — chip-stack persistence across server restarts.
//
// The file on disk carries two things: the settled stacks — a
// { playerId: { name, chips } } map — and the admin ledger, one entry per
// time an admin changes a player's chip count (the override, a plant into
// the file, the reset-all's walk), each with its timestamp, the before and
// after, and the name the entry carried. The store loads once at boot; the
// lobby records settled stacks (between hands) and a leaver's cash-out
// stack (when they stand), flushing with a synchronous write. A missing or
// corrupted file just starts empty. The old flat { playerId: chips } shape
// still reads — its entries load nameless, and the next save rewrites the
// file in the current shape. The admin's stacks browser rides on
// list()/set()/del(): every settled stack, edited or cleared in place;
// clear() wipes the stacks (the ledger outlives the reset — it is the
// history of the file, not its contents), and noteChange() appends the
// ledger, capped at the newest LEDGER_KEEP entries.

const fs = require("node:fs");

// how many ledger entries the file keeps: the newest ones. The ledger is
// an audit trail of admin chip changes, not a database — past this the
// oldest entries fall off the front on the next note
const LEDGER_KEEP = 500;

function validStack (value) {
	return typeof value === "number" && isFinite(value) && value >= 0;
}

// a name worth carrying: a non-blank string, trimmed; anything else is no
// name, and an entry with no name of its own keeps the one it already held
function validName (value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function validLedgerEntry (e) {
	return !!e && typeof e === "object" && !Array.isArray(e) &&
		typeof e.playerId === "string" && e.playerId !== "" &&
		isFinite(e.at) &&
		(e.from === null || validStack(e.from)) &&
		(e.to === null || validStack(e.to));
}

class StackStore {
	constructor (filePath = "./stacks.json") {
		this.filePath = filePath;
		this.stacks = new Map();   // playerId → { name, chips }
		this.ledger = [];          // admin chip changes, oldest first
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty registry
	load () {
		this.stacks.clear();
		this.ledger = [];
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

		// the current shape ({ stacks: { id: { name, chips } }, ledger }) or
		// the old flat map ({ id: chips }) — the v1 values are numbers, the
		// current shape's stacks is an object, so the two never read as each
		// other. A v1 entry loads nameless; the next save rewrites the file.
		let current = !!data.stacks && typeof data.stacks === "object" && !Array.isArray(data.stacks),
			source = current ? data.stacks : data;

		for(let [ id, entry ] of Object.entries(source)) {
			if(!id) continue;
			if(current) {
				if(entry && typeof entry === "object" && validStack(entry.chips)) {
					this.stacks.set(id, { name: validName(entry.name), chips: entry.chips });
				}
			}
			else if(validStack(entry)) {
				this.stacks.set(id, { name: null, chips: entry });
			}
		}

		if(current && Array.isArray(data.ledger)) {
			for(let e of data.ledger) {
				if(validLedgerEntry(e)) {
					this.ledger.push({ at: e.at, playerId: e.playerId, name: validName(e.name), from: e.from, to: e.to });
				}
			}
		}
	}

	get (playerId) {
		let entry = this.stacks.get(playerId);
		return entry ? entry.chips : undefined;
	}

	// the name the file carries for an id, or null: a ghost keeps the last
	// name the store saw it under, a nameless id has none to give
	nameOf (playerId) {
		let entry = this.stacks.get(playerId);
		return entry ? entry.name : null;
	}

	// every settled stack as { id, name, chips } pairs, sorted by id: the
	// admin's view over the file, ghosts and all
	list () {
		return [ ...this.stacks.entries() ]
			.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
			.map(([ id, entry ]) => ({ id: id, name: entry.name, chips: entry.chips }));
	}

	// record a settled stack, carrying the player's name; only a real change
	// — a different stack, or a name where the entry held none — dirties the
	// file. A set with no name leaves the entry's own name alone.
	set (playerId, chips, name) {
		if(!playerId || !validStack(chips)) return false;
		let current = this.stacks.get(playerId),
			named = validName(name),
			entry = { name: named === null && current ? current.name : named, chips: chips };
		if(current && current.chips === chips && current.name === entry.name) return false;
		this.stacks.set(playerId, entry);
		this.dirty = true;
		return true;
	}

	// the ledger's one entry: an admin changed this id's chips. The name is
	// the one the entry carries (the caller's set() has run), from is null
	// when the id held no stack yet, and the entry keeps the newest
	// LEDGER_KEEP of them. Only a real note dirties the file.
	noteChange (playerId, from, to) {
		if(!playerId || !validStack(to)) return false;
		this.ledger.push({
			at: Date.now(),
			playerId: playerId,
			name: this.nameOf(playerId),
			from: validStack(from) ? from : null,
			to: to
		});
		if(this.ledger.length > LEDGER_KEEP) this.ledger.splice(0, this.ledger.length - LEDGER_KEEP);
		this.dirty = true;
		return true;
	}

	// the ledger, newest first — the admin page's reading order
	ledgerList () {
		return [ ...this.ledger ].reverse();
	}

	// remove an entry — a ghost stack cleared, or a settled value wiped; the
	// ledger keeps its history of the change; only a real removal dirties
	// the file
	del (playerId) {
		if(!this.stacks.has(playerId)) return false;
		this.stacks.delete(playerId);
		this.dirty = true;
		return true;
	}

	// wipe every stack at once — the admin's reset-all: ghosts and live
	// stacks alike go; the ledger stays, the resets writing their own entries.
	// Only a real wipe dirties the file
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
		let data = { stacks: {}, ledger: this.ledger };
		for(let [ id, entry ] of this.stacks) data.stacks[id] = entry;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(data, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { StackStore: StackStore, LEDGER_KEEP: LEDGER_KEEP };