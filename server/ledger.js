// server/ledger.js — the admin's chip ledger, persisted across restarts.
//
// The file on disk carries one thing: the ledger, one entry per time an
// admin changes a player's chip count (the bank edit, the reset-all's walk),
// each with its timestamp, the before and the after, the name the change was
// made under, and the table the player held their seat at. The store loads
// once at boot; noteChange() appends the
// entry and a flush with a synchronous write lands it. A missing or corrupted
// file just starts empty. The ledger is the file's whole history — there are
// no settled stacks to keep, every join a fresh buy-in — and it is capped at
// the newest LEDGER_KEEP entries, the oldest falling off the front.

const fs = require("node:fs");

// how many ledger entries the file keeps: the newest ones. The ledger is
// an audit trail of admin chip changes, not a database — past this the
// oldest entries fall off the front on the next note
const LEDGER_KEEP = 500;

function validStack (value) {
	return typeof value === "number" && isFinite(value) && value >= 0;
}

// a name worth carrying: a non-blank string, trimmed; anything else is no
// name, and the entry simply reads without one. The table's name rides the
// same rule — an entry from before the field, or one whose caller had no
// table, reads without one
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

class LedgerStore {
	constructor (filePath = "./ledger.json") {
		this.filePath = filePath;
		this.ledger = [];          // admin chip changes, oldest first
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty ledger
	load () {
		this.ledger = [];
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch {
			return; // no file yet: the ledger starts empty
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the
			// history is gone, so say so rather than lose it in silence
			console.warn("[ledger] " + this.filePath + " is unreadable — starting with an empty ledger");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		// the current shape ({ ledger: […] }); anything else — the old
		// { stacks, ledger } documents, the flat v1 maps — simply carries no
		// ledger, and the next save rewrites the file
		if(Array.isArray(data.ledger)) {
			for(let e of data.ledger) {
				if(validLedgerEntry(e)) {
					this.ledger.push({ at: e.at, playerId: e.playerId, table: validName(e.table), name: validName(e.name), from: e.from, to: e.to });
				}
			}
		}
	}

	// the ledger's one entry: an admin changed this id's chips. The name is
	// the one the change was made under (the caller hands it — the store
	// keeps no stacks to read one from), the table the one the player held
	// their seat at, from is null when the walk had no start worth carrying,
	// and the entry keeps the newest LEDGER_KEEP of them. Only a real note
	// dirties the file.
	noteChange (playerId, from, to, name, table) {
		if(!playerId || !validStack(to)) return false;
		this.ledger.push({
			at: Date.now(),
			playerId: playerId,
			table: validName(table),
			name: validName(name),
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

	// synchronous flush: the file is small and writes happen between admin
	// actions. The write lands on a side file and reaches the path by rename,
	// so a crash mid-write costs the flush and not the file — a torn
	// ledger.json would load empty, and the history would be gone
	save () {
		if(!this.dirty) return false;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ ledger: this.ledger }, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { LedgerStore: LedgerStore, LEDGER_KEEP: LEDGER_KEEP };