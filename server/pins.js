// server/pins.js — the name registry, persisted across restarts.
//
// The file on disk carries one thing: the pins, one entry per claimed name —
// the timestamp of the claim and the sha256 hex of the name's four-digit
// PIN (the digits never reach the file). A name is claimed once and stays
// claimed: the registry is a set of owners, not an archive, so it carries no
// cap. The store loads once at boot; claim() takes the name and a flush with
// a synchronous write lands it. A missing or corrupted file just starts
// empty — every name claimable again, which the log says rather than hides.

const fs = require("node:fs"),
	crypto = require("node:crypto");

const { samePassword } = require("./admin.js");

// the PIN's shape: exactly four digits. The wire may hand a number, so the
// handler String-coerces before the test — 1234 rides, "0421" rides, 123 is
// refused, never truncated
const PIN_RE = /^\d{4}$/;

// the PIN at rest: the sha256 hex of the digits. Unsalted by design — the
// file is gitignored and local, and the hash keeps the digits out of it
// regardless; the compare is the admin's constant-time one against the hex
function hash (pin) {
	return crypto.createHash("sha256").update(pin).digest("hex");
}

// an entry worth carrying: the name a non-empty string, the pin a 64-hex
// string, the claim time finite. Anything else is junk and filters out on load
function validPinEntry (e) {
	return !!e && typeof e === "object" && !Array.isArray(e) &&
		isFinite(e.at) &&
		typeof e.pin === "string" && /^[0-9a-f]{64}$/.test(e.pin);
}

class PinStore {
	constructor (filePath = "./pins.json") {
		this.filePath = filePath;
		this.pins = {};							 // name → { at, pin }
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty registry
	load () {
		this.pins = {};
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch {
			return; // no file yet: every name is claimable
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the claims
			// are gone, so say so rather than lose them in silence
			console.warn("[pins] " + this.filePath + " is unreadable — starting with an empty registry");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data)) return;

		if(data.pins && typeof data.pins === "object" && !Array.isArray(data.pins)) {
			for(let [ name, e ] of Object.entries(data.pins)) {
				if(typeof name === "string" && name !== "" && validPinEntry(e)) {
					this.pins[name] = { at: e.at, pin: e.pin };
				}
			}
		}
	}

	// the name's owner exists
	has (name) {
		return !!this.pins[name];
	}

	// the claim: the name takes the PIN and the file dirties. A taken name
	// keeps its owner — the claim-once rule — and answers false
	claim (name, pin) {
		if(this.pins[name]) return false;
		this.pins[name] = { at: Date.now(), pin: hash(pin) };
		this.dirty = true;
		return true;
	}

	// the held name's proof: the PIN hashes before it compares, against the
	// file's own constant-time compare — the digits are never the compared
	// thing, in memory as much as on disk
	check (name, pin) {
		let e = this.pins[name];
		return !!e && samePassword(e.pin, hash(pin));
	}

	// synchronous flush: the file is small and claims happen between joins.
	// The write lands on a side file and reaches the path by rename, so a
	// crash mid-write costs the flush and not the file — a torn pins.json
	// would load empty, and every claim would be gone
	save () {
		if(!this.dirty) return false;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ pins: this.pins }, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { PinStore: PinStore, PIN_RE: PIN_RE, hash: hash };