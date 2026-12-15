// server/chat.js — the tables' talk, persisted across restarts.
//
// The file on disk carries one thing: the chat, one entry per table —
// { at, name, text } per message, oldest first — enough for a room born over
// the store to wear its table's last words. The store loads once at boot;
// note() appends a message and a flush with a synchronous write lands it. A
// missing or corrupted file just starts empty. Each table's lines are capped
// at the newest CHAT_KEEP messages, the oldest falling off the front — the
// chat is the table's short memory, capped beside the room's own log.

const fs = require("node:fs");

// how many messages per table the file keeps: the newest ones. Past this the
// oldest messages fall off the front on the next note
const CHAT_KEEP = 100;

// a message worth carrying: the stamp, the speaker, the words. Anything else
// is junk and filters out on load
function validChatEntry (e) {
	return !!e && typeof e === "object" && !Array.isArray(e) &&
		isFinite(e.at) &&
		typeof e.name === "string" && e.name !== "" &&
		typeof e.text === "string" && e.text !== "";
}

class ChatStore {
	constructor (filePath = "./chat.json") {
		this.filePath = filePath;
		this.chat = {};            // table name → messages, oldest first
		this.dirty = false;
		this.load();
	}

	// read the file; missing or corrupted content leaves an empty chat, and a
	// table's junk lines filter out without poisoning its siblings
	load () {
		this.chat = {};
		this.dirty = false;

		let raw;
		try {
			raw = fs.readFileSync(this.filePath, "utf8");
		}
		catch {
			return; // no file yet: the chat starts empty
		}

		let data;
		try {
			data = JSON.parse(raw);
		}
		catch {
			// corrupted file: start empty, the next save rewrites it — the
			// talk is gone, so say so rather than lose it in silence
			console.warn("[chat] " + this.filePath + " is unreadable — starting with an empty chat");
			return;
		}
		if(!data || typeof data !== "object" || Array.isArray(data) || !data.chat || typeof data.chat !== "object") return;

		for(let table of Object.keys(data.chat)) {
			let lines = data.chat[table];
			if(!Array.isArray(lines)) continue;
			let kept = lines.filter(validChatEntry);
			if(kept.length) this.chat[table] = kept;
		}
	}

	// the table's one message: something was said. Only a real note dirties
	// the file.
	note (table, name, text) {
		if(typeof table !== "string" || !table ||
			typeof name !== "string" || !name ||
			typeof text !== "string" || !text) return false;

		let lines = this.chat[table] || (this.chat[table] = []);
		lines.push({ at: Date.now(), name: name, text: text });
		if(lines.length > CHAT_KEEP) lines.splice(0, lines.length - CHAT_KEEP);
		this.dirty = true;
		return true;
	}

	// a table's messages, oldest first — the room's birth reading. A copy:
	// the room's log owns its own lines from here
	messages (table) {
		return [ ...(this.chat[table] || []) ];
	}

	// synchronous flush: the file is small and writes happen between words.
	// The write lands on a side file and reaches the path by rename, so a
	// crash mid-write costs the flush and not the file — a torn chat.json
	// would load empty, and the talk would be gone
	save () {
		if(!this.dirty) return false;
		let tmp = this.filePath + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ chat: this.chat }, null, "\t") + "\n");
		fs.renameSync(tmp, this.filePath);
		this.dirty = false;
		return true;
	}
}

module.exports = { ChatStore: ChatStore, CHAT_KEEP: CHAT_KEEP };