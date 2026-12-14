// server/history.js — the hand history, persisted across restarts.
//
// The file on disk carries one thing: the history, one entry per settled
// hand, each carrying the seed and the mulberry32 stream state at the hand's
// start, the deck at the hand's start, the roster and the engine-affecting
// event stream, and the settled result — enough for the hand to be re-run
// faithfully (server/replay.js). The store loads once at boot; noteHand()
// appends the entry and a flush with a synchronous write lands it. A missing
// or corrupted file just starts empty. The history is capped at the newest
// HISTORY_KEEP entries, the oldest falling off the front.

const fs = require("node:fs");

// how many hand records the file keeps: the newest ones. The history is a
// replay archive, not a database — past this the oldest entries fall off the
// front on the next note
const HISTORY_KEEP = 500;

// a record worth carrying: the fields the replay reads, validated lightly —
// at, table, round, seed, state, the deck and roster as arrays, the result as
// an object. Anything else is junk and filters out on load
function validHistoryEntry (e) {
	return !!e && typeof e === "object" && !Array.isArray(e) &&
		isFinite(e.at) &&
		typeof e.table === "string" && e.table !== "" &&
		Number.isInteger(e.round) &&
		isFinite(e.seed) &&
		(e.state === null || isFinite(e.state)) &&
		Array.isArray(e.deck) &&
		Array.isArray(e.roster) &&
		!!e.result && typeof e.result === "object" && !Array.isArray(e.result);
}

class HistoryStore {
	constructor (filePath = "./history.json") {
		this.filePath = filePath;
		this.history = [];         // settled hands, oldest first
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty history
	load () {
		this.history = [];
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch {
			return; // no file yet: the history starts empty
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the
			// history is gone, so say so rather than lose it in silence
			console.warn("[history] " + this.filePath + " is unreadable — starting with an empty history");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		if(Array.isArray(data.history)) {
			for(let e of data.history) {
				if(validHistoryEntry(e)) this.history.push(e);
			}
		}
	}

	// the history's one entry: a hand settled. The record is carried whole —
	// the replay's input — and the history keeps the newest HISTORY_KEEP of
	// them. Only a real note dirties the file.
	noteHand (record) {
		if(!validHistoryEntry(record)) return false;
		this.history.push(record);
		if(this.history.length > HISTORY_KEEP) this.history.splice(0, this.history.length - HISTORY_KEEP);
		this.dirty = true;
		return true;
	}

	// the history, newest first — the admin's reading order
	historyList () {
		return [ ...this.history ].reverse();
	}

	// the newest record for a table's hand, or null when it never settled
	// (or the cap has already let it go)
	find (table, round) {
		if(!Number.isInteger(round)) return null;
		for(let i = this.history.length - 1; i >= 0; i--) {
			let e = this.history[i];
			if(e.table === table && e.round === round) return e;
		}
		return null;
	}

	// synchronous flush: the file is small and writes happen between hands.
	// The write lands on a side file and reaches the path by rename, so a
	// crash mid-write costs the flush and not the file — a torn history.json
	// would load empty, and the archive would be gone
	save () {
		if(!this.dirty) return false;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ history: this.history }, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { HistoryStore: HistoryStore, HISTORY_KEEP: HISTORY_KEEP };