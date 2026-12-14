// poker.js — the game state machine: Table, Player, streets, blinds, payouts.

const deck = require("./engine/deck.js"),
	evaluator = require("./engine/evaluator.js"),
	pots = require("./engine/pots.js"),
	betting = require("./engine/betting.js"),
	rng = require("./engine/rng.js");

const cards = deck.cards;

// blinds for tables created without options
const DEFAULT_BLINDS = { smallBlind: 10, bigBlind: 25 };

// the fresh stack a new player joins with
const DEFAULT_CHIPS = 1000;

// engine tracing: set DEBUG=1 to see wager/payout/stand details
const DEBUG = !!process.env.DEBUG;

function log (...args) {
	if(DEBUG) console.log("[poker.js]", ...args);
}

// blinds must be positive numbers; anything else falls back to the default
function blindOr (value, fallback) {
	return typeof value === "number" && isFinite(value) && value > 0 ? value : fallback;
}

// the blinds schedule: "10/25, 15/30, 20/40" or an array of [sb, bb] pairs.
// Every pair is two positive whole blinds with the small no bigger than the
// big; anything else — including a single pair's worth of garbage — is null,
// so the table stays static. The first pair is the table's opening level.
function parseLevels (value) {
	let pairs = null;
	if(typeof value === "string") {
		pairs = value.split(",");
	}
	else if(Array.isArray(value)) {
		pairs = value;
	}
	else return null;

	let levels = [];
	for(let pair of pairs) {
		let sb, bb;
		if(typeof pair === "string") {
			let m = pair.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
			if(!m) return null;
			sb = Number(m[1]);
			bb = Number(m[2]);
		}
		else if(Array.isArray(pair) && pair.length === 2) {
			sb = pair[0];
			bb = pair[1];
		}
		else return null;

		if(!Number.isInteger(sb) || !Number.isInteger(bb) || sb < 1 || bb < sb) return null;
		levels.push([ sb, bb ]);
	}
	return levels.length ? levels : null;
}

// the escalation trigger: { unit: "rounds" | "minutes", every: number }.
// Rounds count hands and must be whole; minutes may be any positive number
// (tests shrink a minute to milliseconds). Unusable values are null.
function parseEscalation (value) {
	if(!value || typeof value !== "object") return null;
	let unit = value.unit === "rounds" || value.unit === "minutes" ? value.unit : null,
		every = value.every;
	if(!unit || typeof every !== "number" || !isFinite(every) || every <= 0) return null;
	if(unit === "rounds" && !Number.isInteger(every)) return null;
	return { unit: unit, every: every };
}

class Table {
	constructor (tableName, options) {
		options = options || {};
		this.name = tableName;
		this.players = [];
		this.round = 0;
		this.button = 0;
		this.sb = blindOr(options.smallBlind, DEFAULT_BLINDS.smallBlind);
		this.bb = blindOr(options.bigBlind, DEFAULT_BLINDS.bigBlind);
		// the blinds schedule and its trigger: levels["0"] is the opening
		// level, so a table with a schedule opens on it whatever sb/bb said.
		// The level index lives on the table and moves only via setLevel —
		// the room decides when (hands or wall clock) and calls it before
		// each hand.
		this.levels = parseLevels(options.levels);
		this.escalation = this.levels ? parseEscalation(options.escalation) : null;
		this.level = 0;
		if(this.levels) {
			this.sb = this.levels[0][0];
			this.bb = this.levels[0][1];
		}
		// optional seed for deterministic shuffles (replays); unset -> crypto RNG.
		// The seeded source persists across resets so hand sequences stay deterministic.
		// The table carries the seed it was born with — coerced the way
		// createRng coerces it, null when unseeded — so the room's records can
		// name it without reading the source back.
		this.seed = options.seed === undefined || options.seed === null ? null : Number(options.seed) >>> 0;
		this.rng = rng.createRng(options.seed);
		this.reset();
	}

	reset () {
		// pot entries are pushed per street as [round, stage, player, wager]
		// stage 1: preflop, 2: flop, 3: turn, 4: river
		this.stage = 0;
		this.pot = [];
		this.cards = [];
		this.best = [];
		this.winner = [];
		this.lastPayouts = [];
		this.betting = null;
		this.handOver = false;
		// the seat that posted the big blind, set by blinds() each hand — the
		// preflop lead is measured from it, so sitters-out between the blinds
		// and the button cannot skew the first to act
		this.bigIdx = null;
		// the hand ended uncontested — everyone else folded (or left mid-hand)
		// and the survivor takes the pot without a showdown: the result
		// carries no rank and the winner's cards stay hidden (lobby.js reads
		// this to suppress both)
		this.byFold = false;
		this.deck = deck.shuffleDeck(cards, this.rng);

		//reset player hands and wagers
		for(let i = 0; i < this.players.length; i++) {
			this.players[i].wager = 0;
			this.players[i].total = 0;
			this.players[i].hand = [];
			this.players[i].folded = false;
			this.players[i].allIn = false;
		}
	}

	startHand () {
		this.blinds();
		this.deal();
		//preflop first to act: left of the big blind (heads-up: the button/
		//small blind). The nominal lead is the seat after whoever posted the
		//big blind — with sitters-out between that seat and the button, the
		//Betting constructor's walk to the first seat that can act carries it
		//the rest of the way. No blinds posted (fewer than two live seats):
		//the old nominal lead stands.
		let len = this.players.length;
		let start = this.bigIdx != null
			? (this.bigIdx + 1) % len
			: ((len === 2) ? this.button : (this.button + 3) % len);
		this.betting = new betting.Betting(this, start, this.bb);
	}

	act (playerId, action, amount) {
		if(this.handOver || !this.betting) return false;
		if(!this.betting.act(playerId, action, amount)) return false;
		this.evaluateStreet();
		return true;
	}

	evaluateStreet () {
		let live = this.betting.liveIdxs(),
			active = this.betting.activeIdxs();

		//everyone else folded: the last live player wins the pot immediately
		if(live.length <= 1) {
			this.byFold = true;
			this.pushWagers();
			this.showdown();
			return;
		}

		if(!this.betting.done()) return;

		this.pushWagers();

		if(active.length === 0) this.runout();       // all remaining players are all-in
		else if(this.stage === 4) this.showdown();  // river betting complete
		else this.nextStreet();
	}

	nextStreet () {
		if(this.stage === 1) this.flop();
		else if(this.stage === 2) this.turn();
		else this.river();
		//postflop first to act: left of the button (heads-up: the big blind)
		this.betting = new betting.Betting(this, (this.button + 1) % this.players.length, 0);
	}

	runout () {
		while(this.stage < 4) this.nextStreet();
		this.betting = null;
		this.showdown();
	}

	showdown () {
		this.result();
		this.payouts();
		this.handOver = true;
	}

	join (player) {
		if(this.players.find(p => p.name === player.name)) {
			log("player already exists: " + player.name);
			return 0;
		}
		else {
			log(player.name + " has joined table " + this.name);
			this.players.push(player);
			return 1;
		}
	}

	leave (name) {
		//returns true if dealer
		let i = this.players.findIndex(p => p.name === name);
		if(i >= 0) {
			this.players.splice(i, 1);
			if(this.button === i) {
				//dealer is leaving: the next player (now at index i) takes the button
				log("dealer is leaving, button index: " + this.button);
				this.reset();
				this.round++;
				this.button = this.players.length ? i % this.players.length : 0;
				return 1;
			}
			if(i < this.button) this.button--;
			log(name + " has left the table, player index: " + i + ", remaining players: " + this.players.length);
		}
		return 0;
	}

	getPlayer (playerId) {
		return this.players.find(p => p.id === playerId);
	}

	// server-driven stand, safe mid-hand: street wagers go to the pot as dead
	// money, betting seat indices are repaired, the button follows the seats.
	// (leave() by name stays for the engine's own short-stack eviction.)
	stand (playerId) {
		let i = this.players.findIndex(p => p.id === playerId);
		if(i < 0) return false;

		let midHand = this.betting && !this.handOver;
		if(midHand) this.pot.push(this.players[i].bet(this.round, this.stage));

		this.players.splice(i, 1);

		if(midHand) {
			// the repaired pair is hasActed and current: startIdx is the
			// Betting constructor's own bookkeeping (its lead walk runs
			// before any stand), so nothing reads it after construction
			// and the repair would be dead weight
			let b = this.betting,
				len = this.players.length;
			b.hasActed.splice(i, 1);
			if(b.current === i) {
				// the leaver was on lead: hand the turn to the next player who can act
				let next = -1;
				for(let step = 0; step < len; step++) {
					let idx = (i + step) % len,
						p = this.players[idx];
					if(!p.folded && !p.allIn && p.hand.length) { next = idx; break; }
				}
				b.current = next;
			}
			else if(b.current > i) b.current--;
		}

		if(this.players.length) {
			if(this.button === i) this.button = i % this.players.length;
			else if(i < this.button) this.button--;
		}
		else this.button = 0;

		log("stand: player " + playerId + " left, index " + i + ", remaining: " + this.players.length);
		return true;
	}

	nextRound () {
		this.reset();
		this.round++;
		this.button = this.players.length ? (this.button + 1) % this.players.length : 0;
	}

	// move to a level of the schedule (clamped to its ends); the posted
	// blinds follow. A static table (no schedule) stays wherever it is.
	setLevel (idx) {
		if(!this.levels) return this.level;
		this.level = Math.max(0, Math.min(this.levels.length - 1, idx));
		this.sb = this.levels[this.level][0];
		this.bb = this.levels[this.level][1];
		return this.level;
	}

	blinds () {
		let len = this.players.length;
		if(len === 0) return;

		// the seats posting are the ones that will actually play: a sitting-
		// out player posts none. Two live seats keep the heads-up shape — the
		// button posts small blind, the other big — when the button itself is
		// live; otherwise the blinds post to the first two live seats left of
		// the button, as the multi-way rule does.
		let live = this.players.filter(p => !p.away);

		// a lone player (or one live seat among sitters-out) posts no blinds
		if(live.length < 2) {
			this.bigIdx = null;
			return;
		}

		let small, big;
		if(live.length === 2 && !this.players[this.button].away) {
			small = this.players[this.button];
			big = live.find(p => p !== small);
		}
		else {
			let order = [];
			for(let step = 1; step <= len && order.length < 2; step++) {
				let p = this.players[(this.button + step) % len];
				if(!p.away) order.push(p);
			}
			small = order[0];
			big = order[1];
		}

		//short stacked players leave and blinds are reposted for the new seats
		if(small.chips < this.sb) {
			log("asking", small.name, "to leave");
			this.leave(small.name);
			this.blinds();
			return;
		}
		if(big.chips < this.bb) {
			log("asking", big.name, "to leave");
			this.leave(big.name);
			this.blinds();
			return;
		}

		//blinds are street wagers; they reach the pot with the preflop pushWagers
		small.setWager(this.sb);
		big.setWager(this.bb);
		this.bigIdx = this.players.indexOf(big);
	}

	payouts () {
		//award each side pot to the best hand among its eligible (non-folded) contributors.
		//odd chips go to the first winner left of the button, in seat order.
		let entries = this.players.map((p, idx) => ({ idx: idx, total: p.total, folded: p.folded })),
			sidePots = pots.buildPots(entries),
			potTotal = this.pot.reduce((s, e) => s + e[3], 0),
			committed = entries.reduce((s, e) => s + e.total, 0),
			len = this.players.length;

		this.lastPayouts = [];

		// dead money (mid-hand stands) sits in the pot but belongs to no current
		// commitment: fold it into the main pot so it is paid out with the rest
		if(sidePots.length && potTotal !== committed) sidePots[0].amount += potTotal - committed;

		for(let pot of sidePots) {
			if(!pot.eligible.length) continue;

			let winnerIdxs = evaluator.bestRank(pot.eligible.map(i => this.best[i]))[1].map(j => pot.eligible[j]),
				split = Math.floor(pot.amount / winnerIdxs.length),
				remainder = pot.amount - (split * winnerIdxs.length);

			winnerIdxs.sort((a, b) => ((a - this.button - 1 + len) % len) - ((b - this.button - 1 + len) % len));

			// odd chips go to the first winners in seat order; shares records
			// what each winner actually takes, aligned with winners
			let shares = winnerIdxs.map((_, j) => split + (j < remainder ? 1 : 0));

			log("payout", pot.amount, "to", winnerIdxs.map(i => this.players[i].name).join(", "));
			this.lastPayouts.push({ amount: pot.amount, winners: winnerIdxs.map(i => this.players[i].name), shares: shares });

			for(let j = 0; j < winnerIdxs.length; j++) {
				this.players[winnerIdxs[j]].chips += shares[j];
			}
		}
	}

	deal () {
		for(let i = 1; i <= this.players.length; i++) {
			let p = this.players[(this.button+i) % this.players.length];
			// a sitting-out player draws no hand: the empty hand is the engine's
			// own "Sitting out" — betting skips it (ableAt wants cards), the
			// street runs on without it, and result() ranks it as such
			if(!p.away) p.hand = deck.drawHand(this.deck, 2);
		}
		this.stage++;
	}

	flop () {
		deck.drawHand(this.deck, 1); // burn
		let flop = deck.drawHand(this.deck, 3);
		this.cards = this.cards.concat(flop);
		this.stage++;
	}

	turn () {
		deck.drawHand(this.deck, 1); // burn
		let turn = deck.drawHand(this.deck, 1);
		this.cards = this.cards.concat(turn);
		this.stage++;
	}

	river () {
		deck.drawHand(this.deck, 1); // burn
		let river = deck.drawHand(this.deck, 1);
		this.cards = this.cards.concat(river);
		this.stage++;
	}

	pushWagers () {
		for(let i = 0; i < this.players.length; i++) {
			let p = this.players[i];
			this.pot.push(p.bet(this.round, this.stage));
		}
	}

	result () {
		this.best = [];

		for(let i = 0; i < this.players.length; i++) {
			let p = this.players[i];

			//best stays parallel to players so winner indices always address players[]
			if(!p.hand.length) {
				this.best.push([ "Sitting out", -1 ]);
				continue;
			}

			let set = p.hand.concat(this.cards),
				//fewer than 5 cards total (hand ended before the flop): rank the cards as-is
				all = p.hand[0] == "Fold" ? [ p.hand ] : (set.length >= 5 ? evaluator.getCombos(set) : [ set ]),
				ranks = [];
			for(let j = 0; j < all.length; j++) {
				ranks.push(evaluator.rankHand(all[j]));
			}
			this.best.push(evaluator.bestRank(ranks)[0]);
		}
		this.winner = evaluator.bestRank(this.best);

		if(this.winner[0][0] === "Fold" || this.winner[0][0] === "Sitting out") {
			this.winner = [ [ "folding hands", []], [], "Nobody" ];
		}
		else if(this.winner[1].length > 1) {
			let winners = this.players[this.winner[1][0]].name;
			for(let i = 1; i < this.winner[1].length; i++) {
				winners = winners.concat(", ", this.players[this.winner[1][i]].name);
			}
			this.winner.push(winners);
		}
		else {
			this.winner.push(this.players[this.winner[1][0]].name);
		}
	}
}

class Player {
	// the seat's opening stack: the default buy-in, or the amount the room's
	// buy-in handed it (the bank seats min(balance, DEFAULT_CHIPS), so a seat
	// can open short)
	constructor (id, name, chips = DEFAULT_CHIPS) {
		this.id = id;
		this.name = name;
		this.chips = chips;
		this.hand = [];
		this.wager = 0;		// chips committed this street
		this.total = 0;		// chips committed this hand (all streets)
		this.folded = false;
		this.allIn = false;
		this.away = false;		// sitting out: keeps the seat, draws no hand
	}

	setWager (amount) {
		if(amount === 0) return true;
		if(amount > (this.chips + this.wager)) {
			log(this.name, "tried to wager:", amount, "but he only has: ", (this.chips + this.wager));
			return false;
		}
		let diff = (amount - this.wager);
		this.wager += diff;
		this.chips -= diff;
		log(this.name, "wagers:", this.wager);
		if(this.chips === 0) {
			log("ALL IN BABY!");
			this.allIn = true;
		}
		return true;
	}

	bet (round, stage) {
		let bet = [round, stage, this.name, this.wager];
		this.total += this.wager;
		this.wager = 0;
		return bet;
	}

	fold () {
		this.folded = true;
		this.hand = [ "Fold", 0 ];
		log(this.name, "[FOLDS]");
	}
}

module.exports = {
	Table: Table,
	Player: Player,
	DEFAULT_BLINDS: DEFAULT_BLINDS,
	DEFAULT_CHIPS: DEFAULT_CHIPS,
	parseLevels: parseLevels,
	parseEscalation: parseEscalation,
	describeHand: evaluator.describeHand
};