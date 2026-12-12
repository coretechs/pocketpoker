const deck = require("./engine/deck.js"),
	evaluator = require("./engine/evaluator.js"),
	crypto = require("crypto");

const cards = deck.cards;

class Table {
	constructor (tableName) {
		this.name = tableName;
		this.players = [];
		this.round = 0;
		this.button = 0;
		this.sb = 10;
		this.bb = 25;
		this.chips = 0;	// fractional chips carried between rounds until the next pot
		this.reset();
	}

	reset () {
		// each stage push [sidepot,stage,player,chips]
		// index for sidepots (default 0)
		// stage 0: blind, 1: deal, 2: flop, 3: turn, 4: river
		this.stage = 0;
		this.folds = 0;
		this.allIns = 0;
		this.pot = [];
		this.potMin = this.bb;
		this.sidepot = [];
		this.cards = [];
		this.best = [];
		this.winner = [];
		this.deck = deck.shuffleDeck(cards);

		//reset player hands and wagers
		for(let i = 0; i < this.players.length; i++) {
			this.players[i].wager = 0;
			this.players[i].hand = [];
		}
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

	validActions (player) {
		//determine valid actions for current player
		//potMin is the wager to match; a player checks when matched, calls when behind
		let actions = { "fold": true, "check": false, "call": false, "raise": false },
			toCall = this.potMin - player.wager;

		if(player.chips === 0) {
			//broke: can only check if already matched, otherwise fold
			actions.check = toCall <= 0;
		}
		else {
			if(toCall > 0) actions.call = true;
			else actions.check = true;
			if((player.chips + player.wager) > this.potMin) actions.raise = true;
		}

		return actions;
	}

	checkEnd () {
		if((this.folds + this.allIns) === this.players.length) return true;
		return false;
	}

	blinds () {
		let len = this.players.length;
		if(len === 0) return;

		//heads-up: the button posts small blind, other player posts big blind
		let small = (len === 2) ? this.players[this.button] : this.players[(this.button + 1) % len],
			big = (len === 2) ? this.players[(this.button + 1) % len] : this.players[(this.button + 2) % len];

		//if last player, carried chips go back to them
		if(small.name === big.name) {
			small.chips += this.chips;
			this.chips = 0;
			return;
		}

		//short stacked players leave and blinds are reposted for the new seats
		if(small.chips < this.sb) {
			console.log("asking", small.name, "to leave");
			this.leave(small.name);
			this.blinds();
			return;
		}
		if(big.chips < this.bb) {
			console.log("asking", big.name, "to leave");
			this.leave(big.name);
			this.blinds();
			return;
		}

		small.setWager(this.sb);
		big.setWager(this.bb);

		this.pot.push(small.bet(this.round, this.stage));
		this.pot.push(big.bet(this.round, this.stage));

		//fractional chips accumulate in this.chips, join first available betting pot
		if(this.chips) {
			let chips = [0, this.stage, "forfeited", this.chips];
			this.pot.push(chips);
			this.chips = 0;
		}
	}

	bets (wagerFn) {
		//default wager strategy (random bot) — replaced by the betting engine in phase 2
		let defaultWager = () => this.potMin * crypto.randomInt(0, 3);
		if(!wagerFn) wagerFn = defaultWager;

		let i = 1;
		let potGood = 0;

		while(potGood < this.players.length) {
			let p = this.players[(this.button+i) % this.players.length];
			i++;

			if(this.folds === (this.players.length - 1)) {
				//ONE PLAYER REMAINING
				potGood = this.players.length;
				this.pushWagers();
				return true;
			}

			if((this.folds + this.allIns) === this.players.length) {
				//ALL INS AND FOLDS
				potGood = this.players.length;
				this.pushWagers();
				return true;
			}

			if(p.hand && p.hand[0] == "Fold") {
				potGood++;
				continue;
			}

			if(p.action == "allin") {
				potGood++;
				continue;
			}

			if(p.wager === this.potMin) {
				potGood++;
				continue;
			}

			let wager = wagerFn(p, this);

			if(wager >= p.chips) {
				wager = p.chips;
				//all in
			}

			if(p.setWager(wager)) {
				if(p.wager === 0) {
					p.fold();
					this.folds++;
					continue;
				}

				if(p.chips === 0) {
					this.allIns++;
				}
				else if((p.chips + p.wager) < this.potMin) {
					p.unsetWager();
					p.setWager(p.chips);
					this.allIns++;
					console.log("making side pot for:", p.name, " at round:", this.round, "stage:", this.stage, "pot min:", this.potMin);
					this.sidepot.push(p.name);
				}
				else if(p.wager < this.potMin) {
					p.fold();
					this.folds++;
					continue;
				}
				this.potMin = (p.wager >= this.potMin) ? p.wager : this.potMin;
			}
			else {
				console.log(p.name, " hmm shouldnt happen fold");
				p.fold();
				this.folds++;
			}
		};

		this.pushWagers();
		return false;
	}

	payouts () {
		//awards the pot to the winner(s); called once per hand after result()
		let total = 0,
			split = 0,
			change = 0,
			numWinners = (this.winner.length ? this.winner[1].length : 0);

		if(numWinners === 0 || this.winner[0][0] === "Fold" || this.winner[0][0] === "Sitting out") {
			console.log("AWARDING", this.winner);
			return;
		}

		for(let i = 0; i < this.pot.length; i++) {
			total += this.pot[i][3];
		}
		split = total / numWinners;
		change = (split % 1) * numWinners;
		split = Math.floor(split);
		change = Math.round(change);

		console.log("payout total/split/change:", total, "/", split, "/", change);

		for(let j = 0; j < numWinners; j++) {
			let p = this.players[this.winner[1][j]];
			p.chips += split;
			console.log("===", p.name, "wins", split, "chips ===");
		}
		//fractional chips accumulate here and are paid out to next pot
		this.chips += change;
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
		this.wager = 0;
		this.action = "";
		//actions: check, fold, call, raise, allin (raise to max, needed?)
	}

	setWager (amount) {
		if(amount === 0) return true;
		if(amount > (this.chips + this.wager)) {
			console.log(this.name, "tried to wager:", amount, "but he only has: ", (this.chips + this.wager));
			return false;
		}
		let diff = (amount - this.wager);
		this.wager += diff;
		this.chips -= diff;
		console.log(this.name, "wagers:", this.wager);
		if(this.chips === 0) {
			console.log("ALL IN BABY!");
			this.action = "allin";
		}
		return true;
	}

	unsetWager () {
		if(this.wager) {
			console.log(this.name, " pulls back his wager of: ", this.wager);
			this.chips += this.wager;
			this.wager = 0;
			if(this.chips > 0) this.action = "";
		}
	}

	bet (round, stage) {
		let bet = [round, stage, this.name, this.wager];
		this.wager = 0;
		return bet;
	}

	fold () {
		this.hand = [ "Fold", 0 ];
		console.log(this.name, "[FOLDS]");
	}
}

function log (msg) {
	console.log("[poker.js] " + msg);
}

module.exports = {
	Table: Table,
	Player: Player,
	//pure helpers (re-exported for tests and the betting engine)
	rankHand: evaluator.rankHand,
	bestRank: evaluator.bestRank,
	getCombos: evaluator.getCombos,
	handRanks: evaluator.handRanks,
	shuffleDeck: deck.shuffleDeck,
	drawHand: deck.drawHand
};