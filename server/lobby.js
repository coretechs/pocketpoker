// server/lobby.js — table registry + per-table room state machine.
//
// The default tables seed the lobby from tables.json — the committed config
// at the repo's root; no table is hard coded. The entry the file flags
// `home` is the home table: the join's fallback, and the seed's first name.
// The file's tables are the boot's seed, not the run's journal: the close
// and the delete refuse every one of them (the home with its own `home`
// refusal, the rest with `default`) — only the tables the admin's create
// line opens are ever taken down.
//
// A room wraps an engine Table with the server-side lifecycle the protocol
// needs: waiting → inhand → showdown → waiting, auto-start, per-turn action
// timers, the event log, and sanitized per-viewer state snapshots. Spectators
// ride along: they receive snapshots (without hole cards) but never sit.
// A busted player keeps their seat — they sit out the rounds until an admin
// tops the stack up and they toggle back in.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const poker = require("../poker.js");

const DEFAULTS = {
	turnMs: 30000,    // action timer: a timeout checks (if it can) or folds
	startMs: 5000,    // grace period before a waiting table auto-starts
	resultMs: 8000,   // how long results stay up before the next hand
	graceMs: 120000,  // a disconnected seat is held this long, then stood
	logKeep: 100,     // log lines kept per room
	snapshotLog: 30,  // log lines sent with each state snapshot
	smallBlind: poker.DEFAULT_BLINDS.smallBlind,  // table blinds, overridable per room
	bigBlind: poker.DEFAULT_BLINDS.bigBlind
};

// the default tables' seed: tables.json, the committed config the lobby
// seeds itself from. The document is { tables: [ … ] }, each entry a name
// plus the create line's config (blinds, levels, escalation, password,
// seed) and an optional `home` flag — the flagged entry is the home table:
// the join's fallback and the permanent table the admin's close and delete
// refuse. With none flagged, the first entry is home. Every entry that
// reads also joins the seed's refusal set: the seed is the boot's, not
// the run's, and only the create line's tables are ever taken down. Missing or
// corrupted file, junk entries, and unusable configs are the log's word:
// the lobby seeds with what reads, and an unreadable file seeds nothing.
const DEFAULT_TABLES_PATH = path.join(__dirname, "..", "tables.json");

function loadTableDefs (filePath) {
	let defs = [],
		raw;
	try {
		raw = fs.readFileSync(filePath, "utf8");
	}
	catch {
		return defs;   // no file yet: the lobby seeds nothing
	}

	let data;
	try {
		data = JSON.parse(raw);
	}
	catch {
		console.warn("[lobby] " + filePath + " is unreadable — the lobby seeds no tables");
		return defs;
	}
	if(!data || typeof data !== "object" || !Array.isArray(data.tables)) {
		console.warn("[lobby] " + filePath + " carries no tables list — the lobby seeds no tables");
		return defs;
	}

	for(let entry of data.tables) {
		let name = entry && typeof entry === "object" && !Array.isArray(entry) && typeof entry.name === "string" ? entry.name.trim() : "";
		if(!name || name.length > 32) {
			console.warn("[lobby] " + filePath + ": an entry with no usable name — skipped");
			continue;
		}
		let config = parseTableConfig(entry);
		if(config.error) {
			console.warn("[lobby] " + filePath + ": " + name + " — " + config.error.message);
			continue;
		}
		defs.push({ name: name, home: entry.home === true, options: config.options });
	}
	return defs;
}

const STREET_NAMES = { 2: "Flop", 3: "Turn", 4: "River" };

const MAX_PLAYERS = 9;    // seats per table: the ring's slot count (client/render.js)

function err (code, message) {
	return { ok: false, code: code, message: message };
}

// the table's own config, validated — the admin's create line and the
// tables.json loader share this word, so a file entry and a create payload
// are held to the same rules. Unusable levels/escalation values are refused,
// not fallen back from: the admin's word (and the file's) deserve the error.
// Returns { options } — the room's config — or { error }, the err's shape.
function parseTableConfig (options) {
	let tableOptions = {};

	for(let key of [ "smallBlind", "bigBlind" ]) {
		if(options[key] === undefined) continue;
		let value = options[key];
		if(typeof value !== "number" || !isFinite(value) || value <= 0) {
			return { error: err("bad-payload", key + " must be a positive number") };
		}
		tableOptions[key] = value;
	}

	if(options.levels !== undefined && options.levels !== null) {
		let levels = poker.parseLevels(options.levels);
		if(!levels) return { error: err("bad-payload", "levels must read like \"10/25, 15/30\" — whole blinds, small no bigger than big") };
		tableOptions.levels = levels;
	}

	if(options.escalation !== undefined && options.escalation !== null) {
		let esc = poker.parseEscalation(options.escalation);
		if(!esc) return { error: err("bad-payload", "escalation needs unit \"rounds\" or \"minutes\" and a positive every") };
		if(tableOptions.levels === undefined) {
			return { error: err("bad-payload", "escalation needs a levels schedule to climb") };
		}
		tableOptions.escalation = esc;
	}

	// the join password: optional, 1–64 characters once trimmed. An empty
	// (or non-string) one is a refusal, not an unlock — the create line
	// simply leaves the field out to keep the table open
	if(options.password !== undefined && options.password !== null) {
		let pw = typeof options.password === "string" ? options.password.trim() : "";
		if(!pw || pw.length > 64) return { error: err("bad-payload", "password must be 1 to 64 characters") };
		tableOptions.password = pw;
	}

	// the seed: optional, a whole uint32. Absent, the room is born with a
	// random one; a junk one is refused, not fallen back from — the
	// admin's word deserves the error, the levels' own rule
	if(options.seed !== undefined && options.seed !== null) {
		let seed = options.seed;
		if(typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) {
			return { error: err("bad-payload", "seed must be a whole number from 0 to 4294967295") };
		}
		tableOptions.seed = seed;
	}

	return { options: tableOptions };
}

// the engine marks a folded player's hand with a ["Fold", 0] sentinel (and a
// sitter-out holds none); neither is drawable — a client given the sentinel
// would ask the images folder for images/Fold.svg. Snapshots carry real hole
// cards or null, never the sentinel.
function drawableHand (p) {
	return p.hand.length === 2 && p.hand[0] !== "Fold" ? p.hand : null;
}

function listJoin (names) {
	if(names.length < 3) return names.join(" and ");
	return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

function resultText (result) {
	if(!result.winners.length) return "The hand ends with no contest";

	// what each player actually takes, summed across the pots: a split names
	// every recipient with their own amount, and a side pot that went to a
	// different winner reads as a split too
	let totals = new Map();
	for(let pot of result.pots) pot.winners.forEach((w, i) => totals.set(w, (totals.get(w) || 0) + pot.shares[i]));

	let amount = result.pots.reduce((s, p) => s + p.amount, 0),
		names = listJoin(result.winners),
		text;

	if(totals.size > 1) text = names + " split " + amount + " chips (" + result.winners.map(w => w + ": " + totals.get(w)).join(", ") + ")";
	else text = names + " wins " + amount + " chips";

	if(result.rank && result.rank !== "Fold" && result.rank !== "Sitting out") text += " — " + result.rank;
	return text;
}

class TableRoom {
	constructor (name, deps) {
		this.name = name;
		this.deps = deps;           // { io, sessions, options, ledger?, history?, bank?, chat? }
		this.lobby = null;          // set by the Lobby
		// every room is born seeded: the admin's seed at the create line when
		// one arrived, else a random uint32. The seed rides the admin's table
		// view alone — the public registry never carries it (a public seed
		// would leak future deals) — and it is the hand records' hinge: the
		// mulberry32 state at each hand's start replays the deal exactly.
		let seed = deps.options.seed !== undefined && deps.options.seed !== null ?
			deps.options.seed : crypto.randomInt(0, 2 ** 32);
		this.table = new poker.Table(name, {
			smallBlind: deps.options.smallBlind,
			bigBlind: deps.options.bigBlind,
			levels: deps.options.levels,
			escalation: deps.options.escalation,
			seed: seed
		});
		// the join gate: a locked table asks fresh joiners for its password
		// (the handlers' join check); null leaves the table open. The registry
		// carries the flag, never the password.
		this.password = deps.options.password || null;
		this.createdAt = Date.now();   // the time-based escalation's clock zero
		this.status = "waiting";    // waiting | inhand | showdown
		this.log = [];
		// the table's last words: a room born over the chat store wears its
		// table's persisted talk in the log's head, capped beside the room's
		// own keep. The lines rest without an event push — no socket is bound
		// to a room that is only now being born
		let chat = deps.chat;
		if(chat) {
			for(let m of chat.messages(name)) {
				this.log.push({ at: m.at, text: m.name + ": " + m.text, kind: "chat" });
			}
			if(this.log.length > this.options.logKeep) this.log.splice(0, this.log.length - this.options.logKeep);
		}
		this.lastResult = null;
		this.startsAt = null;
		this.turnEndsAt = null;
		this.startTimer = null;
		this.turnTimer = null;
		this.resultTimer = null;
		this.shown = new Set();   // player ids that showed their hand at an uncontested showdown
		// the hand being recorded: the seed, the stream state, the deck, the
		// roster, and the position at the hand's start (captured in beginHand),
		// plus the engine-affecting event stream the hand runs on. onHandOver
		// merges the two into the record the history keeps
		this.handRecord = null;
		this.handEvents = [];
	}

	get options () {
		return this.deps.options;
	}

	roomName () {
		return "table:" + this.name;
	}

	dealer () {
		return this.table.players.length ? this.table.players[this.table.button] : null;
	}

	// the escalation view for snapshots and the registry: null for a static
	// table; otherwise the schedule, the level in force, and the next one —
	// its opening hand (rounds) or its wall-clock minute (minutes). The level
	// shown is the one applied at the last deal; a time-based table's next
	// boundary can pass mid-hand, and the rise lands with the next hand.
	escalationView () {
		let t = this.table;
		if(!t.levels || !t.escalation) return null;

		let next = null;
		if(t.level + 1 < t.levels.length) {
			let pair = t.levels[t.level + 1];
			next = { sb: pair[0], bb: pair[1], at: null, hand: null };
			if(t.escalation.unit === "minutes") next.at = this.createdAt + (t.level + 1) * t.escalation.every * 60000;
			else next.hand = (t.level + 1) * t.escalation.every + 1;
		}
		return { unit: t.escalation.unit, every: t.escalation.every, levels: t.levels, level: t.level, next: next };
	}

	seatOf (playerId) {
		return this.table.players.findIndex(p => p.id === playerId);
	}

	isConnected (playerId) {
		let s = this.deps.sessions.get(playerId);
		return !!s && !!s.socketId;
	}

	// seat a player: resume the existing seat by id — the stacks live in the
	// run, and a resume within the run moves nothing the bank carries, the
	// asked buy-in riding no further than a fresh seat — or take a new one
	// with the bank's buy-in when a bank is wired: the join's own chips when
	// it rides one (the ceiling the balance alone), else the default buy-in,
	// debited. returns the player, or null when another seated player owns
	// the name.
	joinPlayer (playerId, name, chips) {
		let existing = this.table.getPlayer(playerId);
		if(existing) {
			// a rename onto another seat's name would put two players under
			// one name — the engine's name-keyed paths (blinds eviction, the
			// short-stack log) would then act on the wrong player
			if(existing.name !== name && this.table.players.some(p => p !== existing && p.name === name)) return null;
			existing.name = name;
			return existing;
		}
		let p = new poker.Player(playerId, name);
		if(!this.table.join(p)) return null;
		// the buy-in rides the seat's birth, after the join has proven the
		// seat: a refused join (a name clash, a full table) leaves the
		// balance untouched
		let bank = this.deps.bank;
		if(bank) {
			p.chips = bank.buyIn(playerId, name, chips);
			bank.save();
		}
		return p;
	}

	clearTimers () {
		clearTimeout(this.startTimer);
		clearTimeout(this.turnTimer);
		clearTimeout(this.resultTimer);
		this.startTimer = null;
		this.turnTimer = null;
		this.resultTimer = null;
	}

	// ---- state plumbing ----

	// push a fresh sanitized snapshot to every seated socket, and to the
	// seatless sessions bound here — the spectators watching this table
	sync () {
		for(let p of this.table.players) {
			let s = this.deps.sessions.get(p.id);
			if(s && s.socketId) this.deps.io.to(s.socketId).emit("state", this.snapshot(p.id));
		}
		for(let s of this.deps.sessions.byPlayer.values()) {
			if(s.tableName !== this.name || !s.socketId) continue;
			if(s.type === "spectator" || this.seatOf(s.id) < 0) {
				this.deps.io.to(s.socketId).emit("state", this.snapshot(s.id));
			}
		}
	}

	logLine (text, kind) {
		let entry = { at: Date.now(), text: text, kind: kind || "info" };
		this.log.push(entry);
		if(this.log.length > this.options.logKeep) this.log.splice(0, this.log.length - this.options.logKeep);
		this.deps.io.to(this.roomName()).emit("event", entry);
	}

	snapshot (viewerId) {
		let t = this.table,
			viewer = t.getPlayer(viewerId),
			// a viewer without a seat is a spectator: the snapshot carries no
			// hole cards at all, not even the showdown reveal
			spectator = !viewer,
			// the showdown's reveal: a contested hand shows every live hand to
			// the table, while an uncontested win shows nobody until its winner
			// shows — the shown set carries that one hand until the next deal
			showdown = this.status === "showdown",
			contested = showdown && !this.table.byFold,
			shown = pid => this.shown.has(pid),
			betting = t.betting,
			turnId = null,
			legal = null;

		if(this.status === "inhand" && betting && betting.current >= 0) {
			let actor = betting.playerAt(betting.current);
			if(actor) turnId = actor.id;
		}
		if(viewer && turnId === viewer.id) legal = betting.legal(viewer.id);

		let inPot = t.pot.reduce((s, e) => s + e[3], 0),
			inFront = t.players.reduce((s, p) => s + p.wager, 0),
			dealer = this.dealer();

		return {
			v: 1,
			table: this.name,
			status: this.status,
			round: t.round + 1,
			stage: t.stage,
			sb: t.sb,
			bb: t.bb,
			escalation: this.escalationView(),
			button: t.button,
			dealer: dealer ? dealer.name : null,
			spectator: spectator,
			board: t.cards,
			pot: { inPot: inPot, inFront: inFront, total: inPot + inFront },
			players: t.players.map(p => ({
				id: p.id,
				name: p.name,
				chips: p.chips,
				wager: p.wager,
				total: p.total,
				folded: p.folded,
				allIn: p.allIn,
				away: p.away,
				connected: this.isConnected(p.id),
				// hole cards: the owner always sees them; everyone at a
				// contested showdown does — a spectator never, and an
				// uncontested win reveals nobody but the winner until they
				// show (their own you.hand below)
				hand: !spectator && (p.id === viewerId || (showdown && (contested || shown(p.id)))) ? drawableHand(p) : null
			})),
			turn: turnId,
			turnEndsAt: this.turnEndsAt,
			startsAt: this.startsAt,
			log: this.log.slice(-this.options.snapshotLog),
			result: this.lastResult,
			you: viewer ? {
				seat: this.seatOf(viewer.id),
				hand: drawableHand(viewer),
				legal: legal,
				// the show button: an uncontested win's winner, before they
				// show — the client offers the button off this alone
				showable: showdown && this.table.byFold && !viewer.folded && drawableHand(viewer) !== null && !shown(viewer.id)
			} : null
		};
	}

	// ---- lifecycle ----

	// sit out anyone who cannot cover the big blind — no rebuy system yet:
	// the seat, the chips, and the session stay, and the rounds skip the
	// seat. nextHand runs this between hands; beginHand runs it again before
	// the two-player check, because a seated stack can still be drifted below
	// the blind out from under the gate. A top-up rides the next buy-in — the
	// bank is the admin's one chip edit — and the player's own toggle brings
	// them back in.
	sitOutShortStacks () {
		for(let p of [ ...this.table.players ]) {
			if(p.chips < this.table.bb && !p.away) {
				p.away = true;
				this.logLine(p.name + (p.chips ? " is short of the big blind" : " is out of chips") + " and sits out", "leave");
			}
		}
	}

	// the start gate: waiting, two or more live seats, and every live seat
	// connected. A hand never deals to a disconnected seat — the grace holds
	// it — so the start waits for the reconnect (or the lapse, which stands
	// the seat and drops the count below two). A sitting-out seat holds no
	// start either way: it draws no hand, so the gate counts the live seats
	// alone and the table rolls on without it. The dealer's start, the admin's
	// force-start, and the auto-start timer all funnel through here.
	canStart () {
		if(this.status !== "waiting") return false;
		let live = this.table.players.filter(p => !p.away);
		if(live.length < 2) return false;
		return live.every(p => this.isConnected(p.id));
	}

	// the start gate's refusal, named: null when the table is startable,
	// the reason otherwise — the dealer's start and the admin's force-start
	// answer with it, so a held seat reads as what it is instead of a
	// misleading "too-few" against two seated players
	startRefusal () {
		if(this.status !== "waiting") return err("in-hand", "a hand is already in progress");

		let live = this.table.players.filter(p => !p.away);
		if(live.length < 2) return err("too-few", "at least two players are needed");

		let down = live.filter(p => !this.isConnected(p.id)).map(p => p.name);
		if(down.length) return err("disconnected", "the hand waits for " + listJoin(down) + " to reconnect");
		return null;
	}

	// the auto-start countdown, off: the timer dies with startsAt, and the
	// next join or stand re-arms it through scheduleStart. A stale timer
	// would keep the table advertising "auto-starts in Xs" until it finally
	// fired into a gate that refuses it
	cancelStart () {
		clearTimeout(this.startTimer);
		this.startTimer = null;
		this.startsAt = null;
	}

	// the empty table's reset: an escalating table's blinds fall back to the
	// schedule's opening pair, the hand count zeroes with them (the rounds
	// trigger counts from it), and a minutes table's wall clock re-zeros —
	// the emptied room waits on the opening blinds until the first hand
	// deals. A static table holds its blinds: there is no schedule to climb.
	resetEmpty () {
		if(!this.table.levels) return;
		this.table.setLevel(0);
		this.table.round = 0;
		if(this.table.escalation.unit === "minutes") this.createdAt = Date.now();
	}

	// dealer "start" intent and the auto-start timer both funnel here
	beginHand () {
		if(this.status !== "waiting") return false;

		// short stacks sit out before the count: blinds() would evict them
		// mid-start and deal a lone player a hand. The rise below re-runs this
		// at the new blinds — the count that passes here is the old level's
		this.sitOutShortStacks();

		if(!this.table.players.length) {
			this.clearTimers();
			this.sync();
			return false;
		}

		this.cancelStart();

		if(!this.canStart()) {
			this.sync();
			if(this.lobby) this.lobby.broadcastTables();
			return false;
		}

		this.lastResult = null;
		this.shown.clear();

		// the schedule's level for this hand: rounds count hands, minutes
		// count wall clock since the room was created. The rise lands here —
		// between hands the felt keeps the level the last hand posted.
		let levelBefore = this.table.level,
			esc = this.table.escalation,
			idx = 0;
		if(esc) {
			idx = esc.unit === "minutes"
				? Math.floor((Date.now() - this.createdAt) / (esc.every * 60000))
				: Math.floor(this.table.round / esc.every);
		}
		this.table.setLevel(idx);

		// the rise lands: a seat holding chips between the old and the new big
		// blind passed the sit-out gate above at the old level's bb, and the
		// engine's blinds() would evict it mid-start — the one seat-removal
		// path that never funnels through standUp, so the stack would skip the
		// bank's credit. Sitting the short stacks out here at the new blinds
		// prevents the eviction outright (every live seat now covers the big
		// blind, so blinds() finds nobody to evict), and the gate re-checks at
		// the new count: a rise that drops live below two holds the hand, as
		// the start gate does everywhere. The sitter keeps seat, chips, and
		// session — the between-hands short-stack shape — and the record's
		// roster, captured below, carries it as away.
		this.sitOutShortStacks();
		if(!this.canStart()) {
			this.sync();
			if(this.lobby) this.lobby.broadcastTables();
			return false;
		}
		if(this.table.level > levelBefore) {
			this.logLine("The blinds rise to " + this.table.sb + "/" + this.table.bb, "hand");
		}

		// the record's anchor: everything the replay needs from the hand's
		// start, captured before startHand touches the felt. The deck here is
		// the one the last reset() shuffled, and the stream state its point
		// after — a mid-hand eviction's own reshuffle re-runs from exactly
		// here. The round is the DISPLAY hand number, matching "Hand #" and
		// the result's round
		this.handRecord = {
			seed: this.table.seed,
			state: this.table.rng.state(),
			deck: this.table.deck.slice(),
			roster: this.table.players.map(p => ({ id: p.id, name: p.name, chips: p.chips, away: p.away })),
			button: this.table.button,
			round: this.table.round + 1,
			level: this.table.level,
			sb: this.table.sb,
			bb: this.table.bb
		};
		this.handEvents = [];

		let before = this.table.players.map(p => ({ id: p.id, name: p.name, chips: p.chips }));
		this.table.startHand();

		// blinds() may still evict short stacks before the deal — the sit-out
		// above and the re-check make it structurally impossible at a rise, but
		// the loop is the belt: a gone seat's stack credits the bank rather than
		// vanishing, the one removal path standUp's credit would otherwise miss
		let bank = this.deps.bank;
		for(let gone of before) {
			if(!this.table.players.find(p => p.name === gone.name)) {
				this.logLine(gone.name + " is short-stacked and leaves", "leave");
				if(bank) {
					bank.credit(gone.id, gone.chips, gone.name);
					bank.save();
				}
			}
		}

		this.status = "inhand";
		this.logLine("Hand #" + (this.table.round + 1) + " — blinds " + this.table.sb + "/" + this.table.bb, "hand");
		this.armTurn();
		this.sync();
		if(this.lobby) this.lobby.broadcastTables();
		return true;
	}

	// the auto-start countdown: armed when the gate holds, and off when it
	// refuses — the refusal syncs too, so a table the gate has stopped
	// counting (a sitter emptied it, a disconnect holds it) never leaves the
	// room broadcasting a countdown that was never going to fire
	scheduleStart () {
		if(this.status !== "waiting" || this.startTimer) return;
		if(!this.canStart()) {
			this.startsAt = null;
			this.sync();
			return;
		}
		this.startsAt = Date.now() + this.options.startMs;
		this.startTimer = setTimeout(() => {
			this.startTimer = null;
			this.startsAt = null;
			this.beginHand();
		}, this.options.startMs);
		this.startTimer.unref();
		this.sync();
	}

	onHandOver () {
		if(this.status !== "inhand") return;
		this.status = "showdown";
		clearTimeout(this.turnTimer);
		this.turnTimer = null;
		this.turnEndsAt = null;

		this.lastResult = this.buildResult();

		// the record rides the settle: the hand's anchor (the seed, the stream
		// state, the deck, the roster, the position) plus what the hand ran on
		// (the event stream) and how it ended (the raw hands — fold sentinels
		// and sitter-out empties and all, seat order — and the result). The
		// history store is optional, as the ledger's is: a lobby without one
		// simply records nothing
		let store = this.deps.history;
		if(store && this.handRecord) {
			store.noteHand(Object.assign({}, this.handRecord, {
				at: Date.now(),
				table: this.name,
				events: this.handEvents.slice(),
				hands: this.table.players.map(p => ({ id: p.id, name: p.name, hand: p.hand.slice() })),
				result: this.lastResult
			}));
			store.save();
		}

		this.logLine(resultText(this.lastResult), "result");
		this.sync();
		if(this.lobby) this.lobby.broadcastTables();

		clearTimeout(this.resultTimer);
		this.resultTimer = setTimeout(() => {
			this.resultTimer = null;
			this.nextHand();
		}, this.options.resultMs);
		this.resultTimer.unref();
	}

	buildResult () {
		let t = this.table,
			// the result's rank phrase: the winning hand in words — "Pair of
			// 8's", "Ace-high flush" — phrased off the winner's own cards. An
			// uncontested win (everyone else folded) shows no hand: the rank
			// of unshown cards would be theater, so the result carries none;
			// and a winner whose cards won't phrase (no seat resolved behind
			// the win, a fold's sentinel) falls back to the bare rank name.
			rank = null;
		if(!t.byFold && t.winner.length && t.winner[0] && t.winner[0][0]) {
			let w = t.winner[1] && t.winner[1].length ? t.players[t.winner[1][0]] : null;
			rank = w && w.hand.length && w.hand[0] !== "Fold" ? poker.describeHand(w.hand.concat(t.cards)) : t.winner[0][0];
		}
		return {
			round: t.round + 1,
			board: t.cards,
			rank: rank,
			pots: t.lastPayouts,
			winners: [ ...new Set(t.lastPayouts.reduce((acc, p) => acc.concat(p.winners), [])) ]
		};
	}

	nextHand () {
		if(this.status === "inhand") return;
		this.table.nextRound();

		this.sitOutShortStacks();

		this.status = "waiting";

		if(!this.table.players.length) {
			// the empty table stays: a room outlives its players, and only the
			// admin's close and delete take it down. An escalating table's
			// blinds fall back to the opening level here — the hand count
			// zeroes with them and the minutes clock re-zeros — and hold
			// until the first fresh hand deals
			this.clearTimers();
			this.resetEmpty();
			this.sync();
			if(this.lobby) this.lobby.broadcastTables();
			return;
		}

		let dealer = this.dealer();
		this.logLine("The button moves to " + (dealer ? dealer.name : "nobody"), "hand");

		if(this.lobby) this.lobby.broadcastTables();
		if(this.table.players.length >= 2) this.scheduleStart();
		else this.sync();
	}

	// ---- actions ----

	// validate + apply one player action; returns { ok } or { ok, code, message }
	applyAction (playerId, action, to, timedOut) {
		let t = this.table;

		if(this.status !== "inhand" || !t.betting || t.handOver) return err("no-hand", "no hand in progress");
		if(!t.betting.canAct(playerId)) return err("not-your-turn", "it is not your turn");

		let actor = t.betting.playerAt(t.betting.current),
			legal = t.betting.legal(playerId),
			name = actor.name,
			stageBefore = t.stage,
			text = null,
			// what the engine actually receives, for the record's event
			// stream: the allin's resolution reads as its own action, and the
			// raise/allin's resolved target rides along — everything else
			// carries none
			recordedAction = action,
			recordedTo = null,
			ok;

		switch(action) {
			case "fold":
				ok = t.act(playerId, "fold");
				text = name + " folds";
				break;
			case "check":
				ok = t.act(playerId, "check");
				text = name + " checks";
				break;
			case "call":
				ok = t.act(playerId, "call");
				text = name + " calls " + legal.callAmount;
				break;
			case "raise": {
				// amount = total wager target; defaults to the minimum raise,
				// clamped to the stack (anything short of a min raise that is
				// not all-in is rejected by the engine)
				let target = (typeof to === "number" && isFinite(to)) ? Math.min(to, legal.raiseMax) : legal.raiseTo;
				ok = t.act(playerId, "raise", target);
				recordedTo = target;
				text = name + " raises to " + target;
				break;
			}
			case "allin": {
				let target = legal.raiseMax;
				if(target > t.betting.potMin) {
					ok = t.act(playerId, "raise", target);
					recordedAction = "raise";
					recordedTo = target;
					text = name + " raises to " + target;
				}
				else {
					ok = t.act(playerId, "call");
					text = name + " calls " + legal.callAmount;
				}
				break;
			}
			default:
				return err("bad-action", "unknown action: " + action);
		}

		if(!ok) return err("rejected", "the action was rejected");

		// the record's event stream: the accepted action, as the engine took
		// it. Timed-out actions ride the flag — the replay re-runs the action,
		// the flag only says a clock forced it
		this.handEvents.push({ type: "action", who: playerId, action: recordedAction, to: recordedTo, timedOut: !!timedOut });

		if(timedOut) text = name + " times out, " + text.slice(name.length + 1);
		if(actor.allIn) text += " (all-in)";
		this.logLine(text, "action");

		if(t.handOver) this.onHandOver();
		else {
			if(t.stage !== stageBefore) this.logStreet(stageBefore, t.stage);
			this.armTurn();
			this.sync();
		}
		return { ok: true };
	}

	// the uncontested win's show: the winner may put their hand up for the
	// table to see, once, until the next hand begins. A contested showdown
	// already reveals every live hand — there is nothing to show. The payout
	// is settled regardless; this decides only what the table sees.
	setShow (playerId) {
		if(this.status !== "showdown") return err("no-hand", "there is no hand to show");

		let p = this.table.getPlayer(playerId);
		if(!p || !this.table.byFold || p.folded || !drawableHand(p)) return err("rejected", "you hold no uncontested win to show");
		if(this.shown.has(playerId)) return err("rejected", "your hand is already shown");

		this.shown.add(playerId);
		this.logLine(p.name + " shows " + p.hand.join(" "), "action");
		this.sync();
		return { ok: true };
	}

	armTurn () {
		clearTimeout(this.turnTimer);
		this.turnTimer = null;
		this.turnEndsAt = null;

		if(this.status !== "inhand" || !this.table.betting || this.table.handOver) return;

		let actor = this.table.betting.playerAt(this.table.betting.current);
		if(!actor || actor.folded || actor.allIn || !actor.hand.length) return;

		this.turnEndsAt = Date.now() + this.options.turnMs;
		this.turnTimer = setTimeout(() => this.timeout(), this.options.turnMs);
		this.turnTimer.unref();
	}

	timeout () {
		this.turnTimer = null;
		this.turnEndsAt = null;
		if(this.status !== "inhand" || !this.table.betting || this.table.handOver) return;

		let actor = this.table.betting.playerAt(this.table.betting.current);
		if(!actor) return;

		this.applyAction(actor.id, this.table.betting.legal(actor.id).check ? "check" : "fold", null, true);
	}

	logStreet (before, after) {
		let cards = this.table.cards;
		if(after - before === 1) this.logLine(STREET_NAMES[after] + ": " + cards.slice(after === 2 ? 0 : after).join(" "), "street");
		else this.logLine("All-in runout — board: " + cards.join(" "), "street");
	}

	// ---- standing ----

	// the away toggle: a seated player sits out without leaving the game —
	// the seat, the chips, and the session all stay. From the next deal on
	// the seat draws no hand (the engine's own "Sitting out": betting skips
	// it, the blinds post to the live seats beside it), and the start gate
	// counts live seats alone — the table rolls on without it. Mid-hand the
	// toggle folds the live hand at once: the seat's turn passes on the spot
	// (the action's own path when it was the seat's turn, the street's repair
	// otherwise) instead of crawling out on the turn timer.
	// attributed: the admin's sit-out logs its own "The admin sits out X"
	// word — the toggle's line would say the same thing twice
	setAway (playerId, away, attributed) {
		let p = this.table.getPlayer(playerId);
		if(!p) return err("not-seated", "you hold no seat at this table");
		if(p.away === away) return { ok: true, away: away };

		p.away = away;
		if(!attributed) this.logLine(p.name + (away ? " sits out" : " is back"), away ? "leave" : "join");

		// mid-hand: fold the live hand now, the seat out of it this street on
		if(away && this.status === "inhand" && this.table.betting && !this.table.handOver &&
			drawableHand(p) !== null && !p.folded && !p.allIn) {

			let stageBefore = this.table.stage;
			if(this.table.betting.canAct(p.id)) {
				// the seat's own turn: the action's own path — the record takes
				// it as the action it is
				this.table.act(p.id, "fold");
				this.handEvents.push({ type: "action", who: p.id, action: "fold", to: null, timedOut: false });
			}
			else {
				// not the seat's turn: fold and let the street repair itself
				// the way a mid-hand stand's does — the record keeps the two
				// calls apart, the fold event carrying the repair's own path
				p.fold();
				this.table.evaluateStreet();
				this.handEvents.push({ type: "fold", who: p.id });
			}
			this.logLine(p.name + " folds", "action");

			if(this.table.handOver) this.onHandOver();
			else {
				if(this.table.stage !== stageBefore) this.logStreet(stageBefore, this.table.stage);
				this.armTurn();
				this.sync();
			}
		}
		else this.sync();

		// the gate's count moved: a waiting table re-arms its countdown —
		// scheduleStart re-checks the gate and syncs either outcome, and
		// cancelStart first so a toggle that empties the gate cannot leave a
		// stale "auto-starts in Xs" behind
		if(this.status === "waiting") {
			this.cancelStart();
			this.scheduleStart();
		}
		if(this.lobby) this.lobby.broadcastTables();
		return { ok: true, away: away };
	}

	// a player leaves the table: mid-hand their street wagers become dead money
	standUp (playerId) {
		let seat = this.seatOf(playerId),
			leaver = seat >= 0 ? this.table.players[seat] : null,
			name = leaver ? leaver.name : null,
			// the cash-out: the leaver's stack, captured before stand()
			// splices the seat away — the same number the replay records
			// carry for the mid-hand stands' dead money. Mid-hand the street
			// wagers ride the pot, not the stack, so what leaves is the chips
			cashed = leaver ? leaver.chips : 0,
			inHand = this.status === "inhand",
			stageBefore = this.table.stage;

		if(!this.table.stand(playerId)) return false;

		// the bank's half of the leave: the stack rides back into the
		// player's balance (every removal path funnels through here — leave,
		// kick, end-session, the grace's lapse, a table move's freeing)
		let bank = this.deps.bank;
		if(bank) {
			bank.credit(playerId, cashed, name);
			bank.save();
		}

		// the record's stand event: mid-hand stands are dead money and a
		// street repair, so the replay owes them the same. A stand outside a
		// live hand moves nothing the record carries
		if(inHand) this.handEvents.push({ type: "stand", who: playerId });

		this.logLine(name + " leaves the table" + (inHand ? " mid-hand" : ""), "leave");

		// the last seat's stand leaves the room in place — a table outlives
		// its players, and only the admin's close and delete take a room down.
		// An emptying mid-hand rides the hand's own resolve below (no seats
		// left, the street's live count is at most one, so the hand ends
		// uncontested with nothing to contest); the escalation reset rides
		// nextHand, where the room settles back to waiting — or the waiting
		// branch below, when the stand landed between hands

		if(inHand && !this.table.handOver) {
			this.table.evaluateStreet();
			if(this.table.handOver) this.onHandOver();
			else {
				if(this.table.stage !== stageBefore) this.logStreet(stageBefore, this.table.stage);
				this.armTurn();
				this.sync();
			}
		}
		else if(this.table.handOver && inHand) this.onHandOver();
		else if(!inHand) {
			// the countdown dies with the second live seat: a stale timer would
			// keep the table advertising "auto-starts in Xs" until it finally
			// fired and beginHand cleared it. The gate counts live seats, so
			// the count that matters is the live one — a leaver who was sitting
			// out can empty it while seats remain. An emptied waiting table
			// also drops its escalation back to the opening level, the room
			// staying on offer all the while; the mid-hand and showdown
			// empties reach the reset through nextHand's own check
			if(!this.table.players.length && this.status === "waiting") this.resetEmpty();
			let live = this.table.players.filter(p => !p.away).length;
			if(live < 2) this.cancelStart();
			if(live >= 2 && this.status === "waiting") this.scheduleStart();
			else this.sync(); // showdown rides here: the pending result timer moves things along
		}

		return true;
	}
}

class Lobby {
	constructor (deps) {
		this.rooms = new Map();
		this.deps = deps; // { io, sessions, options, tablesPath?, ledger?, history?, bank?, chat? }
		this.homeName = null;
		this.seedNames = new Set();   // the tables.json-seeded names — the close and delete's refusal set

		// the lobby browsers' presence: one entry per socket holding the
		// lobby screen with the pair in hand — { id, name }, the id the
		// pair derives. Not sessions: a browser has never joined, and the
		// registry's binds, graces, and pushes stay theirs alone. The
		// connected players' column and the admin's roster read it beside
		// the sessions' rows
		this.presence = new Map();

		// the default tables seed the lobby from tables.json — the committed
		// config, no table hard coded. deps.tablesPath names the file (null
		// seeds nothing; absent, the repo's tables.json). The home table —
		// the join's fallback, the registry's `home` flag, and the close and
		// delete's refusal — is the entry flagged `home`, the first entry
		// with none flagged. seedNames is the set the close and delete
		// refuse: the names that actually seeded (junk entries and
		// duplicates skip), so only the create line's tables are ever taken
		// down.
		let filePath = deps.tablesPath || DEFAULT_TABLES_PATH,
			defs = deps.tablesPath === null ? [] : loadTableDefs(filePath),
			born = [];
		for(let def of defs) {
			if(this.rooms.has(def.name)) {
				console.warn("[lobby] " + filePath + ": " + def.name + " is listed twice — the first listing stands");
				continue;
			}
			this.getOrCreate(def.name, def.options);
			born.push(def);
		}
		this.seedNames = new Set(born.map(d => d.name));
		if(born.length) this.homeName = (born.find(d => d.home) || born[0]).name;
	}

	get (name) {
		return this.rooms.get(name);
	}

	// tableOptions (e.g. { smallBlind, bigBlind }) override the lobby defaults
	// for the new room only; existing rooms keep their table
	getOrCreate (name, tableOptions) {
		let room = this.rooms.get(name);
		if(!room) {
			let deps = tableOptions ?
				Object.assign({}, this.deps, { options: Object.assign({}, this.deps.options, tableOptions) }) :
				this.deps;
			room = new TableRoom(name, deps);
			room.lobby = this;
			this.rooms.set(name, room);
		}
		return room;
	}

	// the admin's create: a validated getOrCreate for a table that must not
	// exist yet. The options are the table's own config — smallBlind/bigBlind,
	// the levels schedule ("10/25, 15/30" or pairs), the escalation trigger
	// ({ unit: "rounds" | "minutes", every }), the join password, and the
	// birth seed (a whole uint32; absent, a random one) — each
	// optional, each checked before the room is born so a bad payload never
	// leaves a table behind. Unusable levels/escalation values are refused,
	// not fallen back from: the admin's word deserves the error.
	createTable (name, options) {
		if(typeof name !== "string" || !name.trim() || name.trim().length > 32) {
			return err("bad-payload", "name is required (up to 32 characters)");
		}
		name = name.trim();
		if(this.rooms.has(name)) return err("exists", "a table named " + name + " already exists");

		options = options || {};

		// the config's own validation — the create line's checks and the
		// tables.json loader's, one shared word — happens before the room is
		// born, so a bad payload never leaves a table behind
		let config = parseTableConfig(options);
		if(config.error) return config.error;

		this.getOrCreate(name, config.options);
		this.broadcastTables();
		return { ok: true, name: name };
	}

	// the admin's delete: the table goes whether it holds players or not.
	// Lobby.remove's sweep drops the sessions and steps every bound window
	// back to the lobby. The file's tables refuse: the seed is the boot's,
	// not the run's — a default table's deletion would only be undone by
	// the next boot. The home table answers with its own `home` first (the
	// most specific refusal), the rest of the seed with `default`; only the
	// create line's tables are deletable.
	deleteTable (name) {
		if(typeof name !== "string" || !name.trim()) return err("bad-payload", "name is required");

		let room = this.rooms.get(name.trim());
		if(!room) return err("not-found", "no such table");
		if(room.name === this.homeName) return err("home", "the home table cannot be deleted");
		if(this.seedNames.has(room.name)) return err("default", "default tables cannot be deleted — the file's tables return on the next boot");

		this.remove(room);
		return { ok: true, players: room.table.players.length };
	}

	// a room's exit, one way or another: its timers die, and so do the
	// sessions bound to it. Rooms go away on the admin's word alone now —
	// the close and the delete; a table outlives its players, the last one's
	// stand leaving the room in place — but a session bound to a vanished
	// room is a dangling binding whose window freezes on the dead table's
	// last snapshot. The sweep deletes them and pushes the connected sockets
	// "table-gone", so their windows step back to the lobby instead. The
	// swept socket leaves the dead table's room with its session,
	// though: a stay-subscribed ghost would collect a re-created table's log
	// lines under the same name — the moved-socket fix's own residue, for the
	// room that goes away entirely. (That is also what closeTable's own sweep
	// used to do, less the push — it rides the remove now.)
	//
	// The sweep is also what keeps the disconnect handler's grace timer
	// honest: it deletes every bound session — and sessions.delete kills
	// the timer with it — so the timer's callback (which captures its room
	// rather than resolving it by name at fire time) can never outlive the
	// room it stands a seat up in. A removal path that skipped the sweep
	// would stand the seat in the captured room, never a re-created
	// namesake; the capture is the belt, the sweep the braces.
	//
	// The seed's rooms are the ones that never go: the admin's close and
	// delete refuse every tables.json table (the home first, with `home`),
	// and the guarded branch below is the belt to the home's refusals —
	// should the room ever reach here, its timers die as everywhere and the
	// registry rebroadcasts, but the room and the sessions bound to it stay:
	// no sweep, no table-gone, and the watchers' seatless windows sync rather
	// than freeze on the last snapshot.
	remove (room) {
		room.clearTimers();
		// the home guard first: the guarded room stays with its players, so
		// the credit walk below must ride the room's actual exit — a walk
		// ahead of the guard would credit a spared room's seated stacks
		// while the seats live on, double-crediting a second remove()
		if(room.name === this.homeName) {
			room.sync();
			this.broadcastTables();
			return;
		}
		// the room's exit cashes its seated players out: the delete's whole
		// point is a room going away with players, and their stacks would
		// otherwise vanish uncredited (the close only deletes the empty, and
		// the walk is a no-op on a room that holds nobody)
		let bank = this.deps.bank;
		if(bank) {
			for(let p of room.table.players) bank.credit(p.id, p.chips, p.name);
			bank.save();
		}
		this.rooms.delete(room.name);
		for(let s of this.deps.sessions.list()) {
			if(s.tableName !== room.name) continue;
			this.deps.sessions.delete(s.id);
			if(s.socketId) {
				let sock = this.deps.io.sockets.sockets.get(s.socketId);
				if(sock) sock.leave(room.roomName());
				this.deps.io.to(s.socketId).emit("error", { code: "table-gone", message: "the table closed" });
			}
		}
		this.broadcastTables();
	}

	// stop the world: every room's timers die with the server, so a closed
	// lobby never cycles a hand on its own. The walk cashes the seated out
	// first — a shutdown with players at the felt is the delete's shape all
	// over again, the room going away with stacks aboard, and the bank is
	// where the wealth rides across the restart (mid-hand wagers ride the
	// dying hand as dead money ever did; what leaves is the chips)
	halt () {
		let bank = this.deps.bank;
		if(bank) {
			for(let room of this.rooms.values()) {
				for(let p of room.table.players) bank.credit(p.id, p.chips, p.name);
			}
			bank.save();
		}
		for(let room of this.rooms.values()) room.clearTimers();
	}

	// the registry: every table on offer. `locked` flags a password-gated
	// table — the flag only; the password itself never rides the wire here.
	// `home` marks the permanent default table: the one row no removal path
	// takes and the admin's close and delete refuse. `default` marks every
	// tables.json-seeded row — the close and delete's refusal set, home
	// included — so the admin's page can gate its buttons where the server's
	// gate stops.
	list () {
		return [ ...this.rooms.values() ].map(r => this.row(r));
	}

	row (r) {
		return {
			name: r.name,
			players: r.table.players.length,
			max: MAX_PLAYERS,
			status: r.status,
			sb: r.table.sb,
			bb: r.table.bb,
			escalation: r.escalationView(),
			locked: !!r.password,
			home: r.name === this.homeName,
			default: this.seedNames.has(r.name)
		};
	}

	// the admin's registry view: the public rows plus each room's seed — the
	// seed rides the admin's table view alone (the create line's own answer,
	// and the replay records' key), never the public `tables` wire, where a
	// seed would leak future deals
	adminList () {
		return [ ...this.rooms.values() ].map(r => Object.assign(this.row(r), { seed: r.table.seed }));
	}

	// the admin roster: every seated player across the tables with their live
	// chips and connection flag. A busted player keeps their seat — sitting
	// out, flagged `away` — until the stack covers the big blind again and
	// they toggle back in. Spectators hold no chips and stay off the list.
	// The lobby browsers ride it beside the seats: one row per pair the
	// seats do not already carry, table and status "lobby", chips the bank's
	// balance — their money until a seat buys it in (the lazy grant rides the
	// read as ever). Sorted by name, appended after the seats.
	roster () {
		let out = [],
			seen = new Set();
		for(let room of this.rooms.values()) {
			for(let p of room.table.players) {
				seen.add(p.id);
				out.push({
					id: p.id,
					name: p.name,
					table: room.name,
					status: room.status,
					chips: p.chips,
					wager: p.wager,
					total: p.total,
					away: p.away,
					connected: room.isConnected(p.id)
				});
			}
		}
		let browsers = [ ...this.presence.values() ].filter(p => {
			if(seen.has(p.id)) return false;
			seen.add(p.id); // two windows of one pair browse: the row stands once
			return true;
		});
		if(browsers.length) {
			let bank = this.deps.bank;
			browsers.sort((a, b) => a.name.localeCompare(b.name));
			for(let p of browsers) out.push({
				id: p.id,
				name: p.name,
				table: "lobby",
				status: "lobby",
				chips: bank ? bank.balanceOf(p.id, p.name) : null,
				wager: null,
				total: null,
				away: null,
				connected: true
			});
			if(bank) bank.save();
		}
		return out;
	}

	// the lobby browsers' presence: a browse with the pair notes the socket
	// here, a join (the session takes the socket over) and a disconnect
	// forget it. The changed flag is the broadcast's gate — a re-browse of
	// the same pair is no news, a browser arriving is
	notePresence (socketId, id, name) {
		let had = this.presence.get(socketId);
		if(had && had.id === id && had.name === name) return false;
		this.presence.set(socketId, { id: id, name: name });
		return true;
	}

	forgetPresence (socketId) {
		return this.presence.delete(socketId);
	}

	// the lobby's connected players: every session holding a live socket,
	// each with the table it is bound to and what it does there — a seat, or
	// the watch — and every lobby browser beside them, one "lobby" row per
	// pair the sessions do not already carry (two windows of one browser:
	// the session's row is the player, the lobby's hides). The seat decides
	// the status, not the session's type: a "player" session that holds no
	// seat — the admin's end-session leaves one bound and socketed with the
	// seat stood — is at the table the way a watcher is, taking the
	// spectator's snapshot, and reads as watching. A session in the reconnect
	// grace (the socket detached, the seat held) waits off the list: the
	// lobby shows who is here now, not who was. Sorted by table, then name,
	// so the column reads the same on every push.
	connectedPlayers () {
		let out = [],
			seen = new Set();
		for(let s of this.deps.sessions.list()) {
			if(!s.socketId) continue;
			let room = this.rooms.get(s.tableName);
			seen.add(s.id);
			out.push({
				id: s.id,
				name: s.name,
				table: s.tableName,
				status: room && room.seatOf(s.id) >= 0 ? "seated" : "watching"
			});
		}
		for(let p of this.presence.values()) {
			if(seen.has(p.id)) continue;
			seen.add(p.id);
			out.push({ id: p.id, name: p.name, table: "", status: "lobby" });
		}
		out.sort((a, b) => a.table.localeCompare(b.table) || a.name.localeCompare(b.name));
		return out;
	}

	// the admin's chip edit: the bank is the one place it lands. Sets the
	// account's off-table balance outright — the seated stacks are the run's
	// own money and ride untouched, the next buy-in carrying the new figure.
	// An id the bank does not know answers not-found: no junk entry is minted
	// for a typo. A real movement rides the ledger file as one of the admin's
	// chip changes, tabled "bank" — the bank itself is no table's log line.
	setBalance (playerId, balance) {
		if(typeof playerId !== "string" || !playerId.trim()) return err("bad-payload", "playerId is required");
		if(!Number.isInteger(balance) || balance < 0) return err("bad-payload", "balance must be a whole number of at least 0");

		let bank = this.deps.bank;
		if(!bank) return err("not-found", "the bank holds no such account");

		let moved = bank.setBalance(playerId.trim(), balance);
		if(!moved) return err("not-found", "the bank holds no such account");
		if(this.deps.ledger && moved.prev !== moved.balance) {
			this.deps.ledger.noteChange(playerId.trim(), moved.prev, moved.balance, moved.name, "bank");
			this.deps.ledger.save();
		}
		bank.save();
		return { ok: true, balance: moved.balance };
	}

	// admin reset-all: every player's wealth returns to the default buy-in.
	// Each seated player takes the default chips, the walk riding the ledger
	// file as one entry per reset stack, and the bank normalizes beside them
	// — a seated player's entry zeroes (the stack rides back beside it), an
	// unseated one returns to the grant — so the system's whole money is
	// players × the default again. Bank movements ride no ledger, the grant's
	// own rule. Every room that holds players logs it and syncs, so the felt
	// shows the fresh stacks. The tables, the sessions, and any hand in
	// flight live on: this resets money, not play.
	resetAll () {
		let store = this.deps.ledger,
			bank = this.deps.bank,
			count = 0,
			noted = false,
			seated = new Set();

		for(let room of this.rooms.values()) {
			let held = room.table.players.length;
			for(let p of room.table.players) {
				seated.add(p.id);
				let prev = p.chips;
				p.chips = poker.DEFAULT_CHIPS;
				if(store && prev !== p.chips) {
					store.noteChange(p.id, prev, p.chips, p.name, room.name);
					noted = true;
				}
			}
			count += held;
			if(!held) continue;
			room.logLine("The admin resets every stack to " + poker.DEFAULT_CHIPS + " chips", "info");
			room.sync();
		}

		let reset = bank ? bank.resetAll(seated) : 0;
		if(bank) bank.save();
		if(store && noted) store.save();
		return { ok: true, chips: poker.DEFAULT_CHIPS, players: count, bank: reset };
	}

	// admin sit-out: a seated player sits out on the admin's word — the
	// seat, the chips, and the session stay, and the rounds skip them. The
	// player's own toggle is the way back. Mid-hand the sit-out folds the
	// live hand at once, the toggle's own path. A seatless session is not
	// found: the roster's button rides a seated row alone.
	sitOut (playerId) {
		if(typeof playerId !== "string" || !playerId.trim()) return err("bad-payload", "playerId is required");

		let id = playerId.trim();
		for(let room of this.rooms.values()) {
			let seat = room.seatOf(id);
			if(seat < 0) continue;

			let p = room.table.players[seat];
			room.logLine("The admin sits out " + p.name, "info");
			room.setAway(id, true, true); // the attributed line above is the room's word — the toggle's own stays quiet
			return { ok: true, name: p.name };
		}
		return err("not-found", "no such player at any table");
	}

	// admin end-session: a held session's grace ends now. A seated player
	// stands up — standUp cashes them out and repairs the seats, mid-hand or
	// not — and the seat's graceless session drops; a seatless session (a
	// spectator) drops with its socket detached, the kick's own shape. The
	// end that empties the room leaves the room standing: a table outlives
	// its players, and only the admin's close and delete take a room down.
	// The registry re-broadcasts on the way out, the disconnect path's own
	// lesson: the stand moved the table's count and the session's column
	// entry moved with it (a kept seatless session flips to the watch, the
	// dropped one leaves), and the column would otherwise stay stale until
	// the next join.
	endSession (playerId) {
		if(typeof playerId !== "string" || !playerId.trim()) return err("bad-payload", "playerId is required");

		let id = playerId.trim();
		for(let room of this.rooms.values()) {
			let seat = room.seatOf(id);
			if(seat < 0) continue;

			let p = room.table.players[seat],
				session = this.deps.sessions.get(id);
			room.logLine("The admin ends " + p.name + "'s session", "info");
			room.standUp(id);
			if(session && !session.socketId) this.deps.sessions.delete(id);
			this.broadcastTables();
			return { ok: true, name: p.name };
		}

		// a seatless session drops with its socket detached, the kick's own
		// shape: without the detach a connected spectator's window keeps
		// collecting the room's pushes with no session behind them and no
		// snapshots to reconcile them. The push steps the window back to the
		// lobby on the client's existing step-back trigger
		let s = this.deps.sessions.get(id);
		if(s) {
			if(s.socketId) {
				let room = this.rooms.get(s.tableName),
					sock = this.deps.io.sockets.sockets.get(s.socketId);
				if(sock) {
					if(room) sock.leave(room.roomName());
					sock.emit("error", { code: "kicked", message: "the admin ended your session" });
				}
			}
			this.deps.sessions.delete(id);
			this.broadcastTables();
			return { ok: true, dropped: true, name: s.name };
		}
		return err("not-found", "no such player at any table");
	}

	// admin kick: the player goes now, seated or watching. A seated player
	// stands up — the leave path's own cash-out and mid-hand repair (wagers
	// just turned into dead money, the street repairing around the gone
	// seat) — and the session ends with its grace. The socket is detached
	// with both: out of the table's room and pushed "kicked", which steps
	// the window back to the lobby. The session goes before the stand — the
	// order the room's exit sweep once demanded, kept as the kick's own
	// shape. A seatless session (a spectator) is simply detached the same
	// way. The rejoin stays open, and so does the room: the kick clears the
	// seat, not the door — a table outlives its players. The registry
	// re-broadcasts on the way out too, the leave path's own rule: the stand
	// moved the table's count and the session left the connected players'
	// column, and a window's departure leaves the column at once — the
	// disconnect path's lesson, which the kick owes as well.
	kick (playerId) {
		if(typeof playerId !== "string" || !playerId.trim()) return err("bad-payload", "playerId is required");

		// the detach: the socket leaves the table's room and is told the
		// kick — the window steps back to the lobby on the push
		let kickOut = (session, room) => {
			if(!session || !session.socketId) return;
			let sock = this.deps.io.sockets.sockets.get(session.socketId);
			if(!sock) return;
			if(room) sock.leave(room.roomName());
			sock.emit("error", { code: "kicked", message: "the admin kicked you from the table" });
		};

		let id = playerId.trim();
		for(let room of this.rooms.values()) {
			let seat = room.seatOf(id);
			if(seat < 0) continue;

			let p = room.table.players[seat],
				session = this.deps.sessions.get(id);

			room.logLine("The admin kicks " + p.name, "info");
			kickOut(session, room);
			this.deps.sessions.delete(id);
			room.standUp(id);
			this.broadcastTables();
			return { ok: true, name: p.name };
		}

		// a seatless session — a spectator — is simply detached
		let s = this.deps.sessions.get(id);
		if(s) {
			kickOut(s, this.rooms.get(s.tableName));
			this.deps.sessions.delete(id);
			this.broadcastTables();
			return { ok: true, name: s.name };
		}
		return err("not-found", "no such player at any table");
	}

	// admin force-start: the dealer's start intent without the dealer gate —
	// the room's own checks (waiting status, two-player count, connected
	// seats, short stacks) all still apply
	startTable (name) {
		if(typeof name !== "string" || !name.trim()) return err("bad-payload", "name is required");

		let room = this.get(name.trim());
		if(!room) return err("not-found", "no such table");
		let refusal = room.startRefusal();
		if(refusal) return refusal;
		if(!room.beginHand()) return err("too-few", "at least two players are needed");
		return { ok: true };
	}

	// admin close: an empty table goes away — its timers die with it, and the
	// sessions bound to it (the spectators) drop with it via Lobby.remove's
	// sweep, which also steps their windows back to the lobby. The file's
	// tables refuse, the home answering its own `home` first and the rest of
	// the seed `default` — the refusal answers ahead of the not-empty count
	// so the most specific answer wins, and a default's close would only be
	// undone by the next boot. Only the create line's tables close.
	closeTable (name) {
		if(typeof name !== "string" || !name.trim()) return err("bad-payload", "name is required");

		let room = this.get(name.trim());
		if(!room) return err("not-found", "no such table");
		if(room.name === this.homeName) return err("home", "the home table cannot be closed");
		if(this.seedNames.has(room.name)) return err("default", "default tables cannot be closed — the file's tables return on the next boot");
		if(room.table.players.length) return err("not-empty", room.table.players.length + " player(s) still seated");

		this.remove(room);
		return { ok: true };
	}

	// admin announcement: one line into every table's log, pushed to whoever
	// is connected — seated or spectating
	broadcast (text) {
		if(typeof text !== "string" || !text.trim()) return err("bad-payload", "text is required");

		let line = text.trim();
		for(let room of this.rooms.values()) room.logLine("The admin announces: " + line, "info");
		return { ok: true };
	}

	// push the table registry — and the connected players beside it — to
	// every socket watching the lobby; the admin back office (deps.adminSync,
	// wired by server.js) rides along
	broadcastTables () {
		this.deps.io.emit("tables", this.list());
		this.deps.io.emit("players", this.connectedPlayers());
		if(this.deps.adminSync) this.deps.adminSync();
	}
}

module.exports = { Lobby: Lobby, DEFAULTS: DEFAULTS, MAX_PLAYERS: MAX_PLAYERS };