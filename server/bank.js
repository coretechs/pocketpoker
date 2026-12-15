// server/bank.js — the players' bank, persisted across restarts.
//
// The file on disk carries one thing: a balance per player, keyed by the
// account's id — the sha256 of the name-and-password pair, derived on every
// join and stored nowhere (handlers.js's accountId, opaque to the bank: its
// units and movements ride the key untouched). The bank is the players'
// off-table money: a seat
// costs a buy-in from the balance, a cash-out credits it back, and the
// balance follows the player across tables, sessions, and restarts while
// the stacks live in the run. A first-time player is granted a fresh
// DEFAULT_CHIPS the first the bank is read for them — no seeded pool the
// admin tops up; the grant is the bank's first movement, and a player's
// balance therefore always starts at the buy-in. It is also the admin's
// one chip-editing surface: setBalance() sets an entry's balance outright,
// the seated stacks being the run's own money beside it.
//
// The store loads once at boot; the movements dirty it and a flush with a
// synchronous write lands it, the ledger's own shape. A missing or corrupted
// file just starts empty — the grants re-make the entries that matter.
// There is no journal: the file carries balances, not history; the ledger
// stays the admin's audit trail, and the game's own movements ride nothing.

const fs = require("node:fs");
const poker = require("../poker.js");

// the first-time grant, and the ceiling an unasked buy-in takes: the
// default buy-in — the bank's money starts where the run's stacks start. An
// asked buy-in (the join's own chips) answers only to the balance, not this
const GRANT = poker.DEFAULT_CHIPS;

function validEntry (value) {
	return !!value && typeof value === "object" && !Array.isArray(value) &&
		typeof value.balance === "number" && isFinite(value.balance) && value.balance >= 0;
}

// a name worth carrying: a non-blank string, trimmed; anything else is no
// name, and the entry simply reads without one. The name rides current on
// every movement — the admin's future eyes read it, the ledger's own rule
function validName (value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

class BankStore {
	constructor (filePath = "./bank.json") {
		this.filePath = filePath;
		this.bank = new Map();      // playerId → { at, name, balance }
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty bank
	load () {
		this.bank = new Map();
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch {
			return; // no file yet: the bank starts empty
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the
			// balances are gone, so say so rather than lose them in silence
			console.warn("[bank] " + this.filePath + " is unreadable — starting with an empty bank");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		// the current shape ({ bank: { id: entry } }); junk ids and junk
		// entries filter out, the ledger's own load rule
		if(data.bank && typeof data.bank === "object" && !Array.isArray(data.bank)) {
			for(let [ id, entry ] of Object.entries(data.bank)) {
				if(id && validEntry(entry)) {
					this.bank.set(id, { at: isFinite(entry.at) ? entry.at : null, name: validName(entry.name), balance: entry.balance });
				}
			}
		}
	}

	// the entry, made on the spot when missing: the lazy grant. A first-time
	// player's balance starts at the buy-in — the grant is the bank's first
	// movement — so any read (the lobby's figure, a buy-in, a credit) makes
	// the entry honest rather than answering a null the caller must guess at
	entry (playerId, name) {
		let entry = this.bank.get(playerId);
		if(!entry) {
			entry = { at: Date.now(), name: validName(name), balance: GRANT };
			this.bank.set(playerId, entry);
			this.dirty = true;
		}
		else if(name !== undefined && validName(name)) entry.name = validName(name);
		return entry;
	}

	// the balance as it stands, granted if never read: the lobby's figure
	balanceOf (playerId, name) {
		return this.entry(playerId, name).balance;
	}

	// the seat's buy-in: seats min(ask, balance) and debits exactly that,
	// returning the amount the seat opens with. The ask is the join's own
	// chips when it rides one — the ceiling is the balance alone — and the
	// grant's cap when it does not (an unasked seat takes the default, as
	// ever). A junk ask reads as none. A short balance seats short (the
	// short-stack rule sits the seat out below the blind), and a zero balance
	// seats at nothing — the admin's bank edit is the recovery. Only a real
	// debit dirties the file
	buyIn (playerId, name, chips) {
		let entry = this.entry(playerId, name),
			ask = Number.isInteger(chips) && chips >= 0 ? chips : GRANT,
			seat = Math.min(entry.balance, ask);
		entry.balance -= seat;
		entry.at = Date.now();
		if(seat > 0) this.dirty = true;
		return seat;
	}

	// the admin's hand on the balance: the bank is the one place the admin
	// edits chips, and this sets the entry's balance outright — the seated
	// stacks are their own money and ride untouched. An id the bank does not
	// know answers null: no junk entry is minted for a typo. Only a real
	// movement dirties the file
	setBalance (playerId, balance) {
		let entry = this.bank.get(playerId);
		if(!entry) return null;
		let prev = entry.balance;
		if(prev !== balance) {
			entry.balance = balance;
			entry.at = Date.now();
			this.dirty = true;
		}
		return { prev: prev, balance: balance, name: entry.name };
	}

	// the cash-out: the leaver's stack rides back into the balance. An entry
	// that somehow never opened (a file wiped under a seated room, say) takes
	// the credit and makes its own entry — at the grant, as every entry
	// opens; forgiving, the money is the money. Only a real credit dirties
	// the file
	credit (playerId, chips, name) {
		if(!(typeof chips === "number" && isFinite(chips) && chips > 0)) return this.balanceOf(playerId, name);
		let entry = this.entry(playerId, name);
		entry.balance += chips;
		entry.at = Date.now();
		this.dirty = true;
		return entry.balance;
	}

	// the admin's reset-all, the bank's half: every player's wealth returns
	// to the buy-in — a seated player's entry zeroes (their stack rides back
	// to the default beside it), an unseated one returns to the grant. The
	// walk takes the seated ids the rooms collect; entries for players with
	// none are left to the unseated side. Only a real movement dirties
	resetAll (seatedIds) {
		let moved = 0;
		for(let [ id, entry ] of this.bank) {
			let to = seatedIds.has(id) ? 0 : GRANT;
			if(entry.balance !== to) {
				entry.balance = to;
				entry.at = Date.now();
				moved++;
			}
		}
		if(moved) this.dirty = true;
		return moved;
	}

	// the entries as the admin's future eyes read them: one plain row per
	// player, by name
	list () {
		return [ ...this.bank.entries() ]
			.map(([ id, e ]) => ({ id: id, name: e.name, balance: e.balance }))
			.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
	}

	// synchronous flush: the file is small and the movements land between
	// joins and leaves. The write lands on a side file and reaches the path
	// by rename, so a crash mid-write costs the flush and not the file — a
	// torn bank.json would load empty, and the balances would be gone
	save () {
		if(!this.dirty) return false;
		let out = {};
		for(let [ id, e ] of this.bank) out[id] = e;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ bank: out }, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { BankStore: BankStore, GRANT: GRANT };