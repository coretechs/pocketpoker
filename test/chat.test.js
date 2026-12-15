// test/chat.test.js — the tables' talk store in isolation.
//
// Covers the load-side edge cases (missing file, corrupted file, junk
// entries), the note's semantics (what dirties, what the cap keeps), the
// per-table reading, the room's birth over the store, and the atomic flush.
// Each store gets its own temp file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatStore, CHAT_KEEP } = require("../server/chat.js");
const { Lobby, DEFAULTS } = require("../server/lobby.js");
const { Sessions } = require("../server/connection.js");

function fakeIo () {
	return { to: () => ({ emit: () => {} }), emit: () => {} };
}

function tempFile (t) {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-chat-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "chat.json");
}

test("chat: a missing file loads empty and writes nothing until a save", t => {
	let file = tempFile(t);
	let store = new ChatStore(file);

	assert.deepEqual(store.messages("House Table"), [], "an untalked table reads as nothing");
	assert.equal(store.save(), false, "a clean store does not write");
	assert.equal(fs.existsSync(file), false);
});

test("chat: a corrupted file loads empty and the next note's save rewrites it", t => {
	let file = tempFile(t);
	fs.writeFileSync(file, "{ broken json !!!");

	let store = new ChatStore(file);
	assert.deepEqual(store.chat, {}, "corruption falls back to an empty chat");

	assert.equal(store.note("House Table", "Ann", "hi"), true);
	assert.equal(store.save(), true);

	let reloaded = new ChatStore(file);
	assert.deepEqual(reloaded.messages("House Table").map(m => m.text), [ "hi" ],
		"the rewrite is readable");
});

test("chat: note keeps the message, and only real notes dirty", t => {
	let file = tempFile(t);
	let store = new ChatStore(file);

	assert.equal(store.note("House Table", "Ann", "gl hf"), true);
	let [ line ] = store.messages("House Table");
	assert.equal(line.name, "Ann");
	assert.equal(line.text, "gl hf");
	assert.ok(isFinite(line.at), "the stamp rides the note");
	assert.equal(store.save(), true, "the note dirties the file");
	assert.equal(store.save(), false, "and the flush cleans the store");

	// junk notes are no notes, and never dirty: the words need their table,
	// their speaker, and themselves
	assert.equal(store.note("", "Ann", "hi"), false, "a nameless table is no table");
	assert.equal(store.note("H", "", "hi"), false, "a speakerless line is no line");
	assert.equal(store.note("H", "Ann", "   " === "hi" ? "" : ""), false, "an empty text is nothing said");
	assert.equal(store.note("H", "Ann"), false);
	assert.equal(store.save(), false, "the junk left the store clean");
});

test("chat: the notes reach the file and read back, junk lines filtered", t => {
	let file = tempFile(t);
	let store = new ChatStore(file);

	store.note("House Table", "Ann", "hi");
	store.note("High Table", "Bob", "hey");
	store.save();

	let reloaded = new ChatStore(file);
	assert.deepEqual(Object.keys(reloaded.chat).sort(), [ "High Table", "House Table" ], "the notes survive the flush");
	assert.deepEqual(reloaded.messages("House Table").map(m => m.text), [ "hi" ]);
	assert.deepEqual(reloaded.messages("High Table").map(m => m.text), [ "hey" ]);

	// a junk line does not poison the rest, and an emptied table drops out
	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.chat["House Table"].push({ at: 1 });
	data.chat["House Table"].push(null);
	data.chat["Ghost"] = "not a list";
	data.chat["Empty"] = [];
	fs.writeFileSync(file, JSON.stringify(data));
	let third = new ChatStore(file);
	assert.equal(third.messages("House Table").length, 1, "the junk lines are filtered on load");
	assert.deepEqual(third.messages("Ghost"), [], "a table that never carried a list reads as nothing");
	assert.equal("Empty" in third.chat, false, "an emptied table drops out");
});

test("chat: each table keeps the newest CHAT_KEEP messages", t => {
	let file = tempFile(t);
	let store = new ChatStore(file);

	for(let i = 0; i <= CHAT_KEEP + 5; i++) store.note("House Table", "Ann", "line " + i);

	let lines = store.messages("House Table");
	assert.equal(lines.length, CHAT_KEEP, "the oldest messages fell off the front");
	assert.equal(lines[0].text, "line 6", "the lines run from the first that fit");
	assert.equal(lines[lines.length - 1].text, "line " + (CHAT_KEEP + 5), "and the newest is the newest");
});

test("chat: a room born over the store wears the table's last words", () => {
	let dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokerpoker-chat-birth-"));
	try {
		let store = new ChatStore(path.join(dir, "chat.json"));
		store.note("House Table", "Ann", "hi");
		store.note("House Table", "Bob", "yo");
		store.note("High Table", "Cy", "hey");

		let lobby = new Lobby({ io: fakeIo(), sessions: new Sessions(), options: Object.assign({}, DEFAULTS), chat: store, tablesPath: null });
		let room = lobby.getOrCreate("House Table");
		assert.deepEqual(room.log.map(l => [ l.kind, l.text ]), [ [ "chat", "Ann: hi" ], [ "chat", "Bob: yo" ] ],
			"the persisted talk rests in the room's log, oldest first");

		let other = lobby.getOrCreate("High Table");
		assert.deepEqual(other.log.map(l => l.text), [ "Cy: hey" ], "each room reads its own table's lines");

		// the room's log owns its lines from here: the store's copy stands
		assert.equal(store.messages("House Table").length, 2);

		// and a room born without the store is born silent
		let bare = new Lobby({ io: fakeIo(), sessions: new Sessions(), options: Object.assign({}, DEFAULTS), tablesPath: null });
		assert.deepEqual(bare.getOrCreate("House Table").log, [], "a storeless lobby's rooms start empty");
	}
	finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("chat: the flush lands by rename, leaving no side file behind", t => {
	let file = tempFile(t);
	let store = new ChatStore(file);

	store.note("House Table", "Ann", "hi");
	assert.equal(store.save(), true);
	assert.equal(store.save(), false, "the flush cleans the store");

	let data = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(data), [ "chat" ], "the file carries the chat alone");
	assert.deepEqual(data.chat["House Table"].map(m => m.text), [ "hi" ],
		"the file holds the messages, oldest first");
	assert.equal(fs.existsSync(file + ".tmp"), false, "the side file renamed into place, nothing left behind");
});