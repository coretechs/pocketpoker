const deck = require("./engine/deck.js"),
	evaluator = require("./engine/evaluator.js"),
	pots = require("./engine/pots.js"),
	betting = require("./engine/betting.js"),
	rng = require("./engine/rng.js");

const cards = deck.cards;

// blinds for tables created without options
const DEFAULT_BLINDS = { smallBlind: 10, bigBlind: 25 };

// engine tracing: set DEBUG=1 to see wager/payout/stand details
const DEBUG = !!process.env.DEBUG;

function log (...args) {
	if(DEBUG) console.log("[poker.js]", ...args);
}

// blinds must be positive numbers; anything else falls back to the default
function blindOr (value, fallback) {
	return typeof value === "number" && isFinite(value) && value > 0 ? value : fallback;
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
		// optional seed for deterministic shuffles (replays); unset -> crypto RNG.
		// The seeded source persists across resets so hand sequences stay deterministic.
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
		this.deck = deck.shuffleDeck(cards, this.rng);

		//reset player hands and wagers
		for(let i = 0; i < this.players.length; i++) {
			this.players[i].wager = 0;
			this.players[i].total = 0;
			this.players[i].hand = [];
			this.players[i].folded = false;
			this.players[i].allIn = false;
			this.players[i].action = "";
		}
	}

	startHand () {
		this.blinds();
		this.deal();
		//preflop first to act: left of the big blind (heads-up: the button/small blind)
		let len = this.players.length;
		this.betting = new betting.Betting(this, (len === 2) ? this.button : (this.button + 3) % len, this.bb);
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
			let b = this.betting,
				len = this.players.length;
			b.hasActed.splice(i, 1);
			if(b.startIdx > i) b.startIdx--;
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

	switchSeats (playerId1, playerId2) {
		let idx1 = this.players.findIndex(p => p.id === playerId1),
			idx2 = this.players.findIndex(p => p.id === playerId2);

		if(idx1 < 0 || idx2 < 0 || idx1 === idx2) return 0;

		let temp = this.players[idx1];
		this.players[idx1] = this.players[idx2];
		this.players[idx2] = temp;
		if(this.button === idx1) this.button = idx2;
		else if(this.button === idx2) this.button = idx1;
		return 1;
	}

	nextRound () {
		this.reset();
		this.round++;
		this.button = this.players.length ? (this.button + 1) % this.players.length : 0;
	}

	blinds () {
		let len = this.players.length;
		if(len === 0) return;

		//heads-up: the button posts small blind, other player posts big blind
		let small = (len === 2) ? this.players[this.button] : this.players[(this.button + 1) % len],
			big = (len === 2) ? this.players[(this.button + 1) % len] : this.players[(this.button + 2) % len];

		//a lone player posts no blinds
		if(small.name === big.name) return;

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

			log("payout", pot.amount, "to", winnerIdxs.map(i => this.players[i].name).join(", "));
			this.lastPayouts.push({ amount: pot.amount, winners: winnerIdxs.map(i => this.players[i].name) });

			for(let j = 0; j < winnerIdxs.length; j++) {
				this.players[winnerIdxs[j]].chips += split + (j < remainder ? 1 : 0);
			}
		}
	}

	deal () {
		for(let i = 1; i <= this.players.length; i++) {
			this.players[(this.button+i) % this.players.length].hand = deck.drawHand(this.deck, 2);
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
	constructor (id, name) {
		this.id = id;
		this.name = name;
		this.chips = 1000;
		this.hand = [];
		this.wager = 0;		// chips committed this street
		this.total = 0;		// chips committed this hand (all streets)
		this.folded = false;
		this.allIn = false;
		this.action = "";
		//actions: check, fold, call, raise, allin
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
			this.action = "allin";
		}
		return true;
	}

	unsetWager () {
		if(this.wager) {
			log(this.name, " pulls back his wager of: ", this.wager);
			this.chips += this.wager;
			this.wager = 0;
			if(this.chips > 0) {
				this.allIn = false;
				this.action = "";
			}
		}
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
	//pure helpers (re-exported for tests and the betting engine)
	rankHand: evaluator.rankHand,
	bestRank: evaluator.bestRank,
	getCombos: evaluator.getCombos,
	handRanks: evaluator.handRanks,
	shuffleDeck: deck.shuffleDeck,
	drawHand: deck.drawHand,
	createRng: rng.createRng
};