// engine/betting.js — per-street betting state machine
//
// Owns one betting round (street): turn order, the wager to match (potMin),
// min-raise rules, and acted-once-around detection. Player money state lives
// on the Player (wager/chips/allIn/folded/total); the table pushes wagers to
// the pot when the street ends.

class Betting {
	// table: Table; startIdx: first player to act this street; potMin: wager to match (bb preflop, 0 postflop)
	constructor (table, startIdx, potMin) {
		this.table = table;
		this.startIdx = startIdx % table.players.length;
		this.current = this.startIdx;
		this.potMin = potMin;
		this.minRaise = table.bb;
		this.hasActed = table.players.map(() => false);

		// the nominal lead seat can already be out of the betting (a postflop
		// start may land on a player who folded or shoved preflop): the lead
		// passes to the next seat that can act. If nobody can, the street is
		// complete and evaluateStreet ends it without consulting current.
		let len = table.players.length;
		for(let step = 0; step < len && !this.ableAt(this.current); step++) {
			this.current = (this.current + 1) % len;
		}
	}

	// may this seat act: in the hand, not folded, not all-in, holding cards
	ableAt (idx) {
		let p = this.table.players[idx];
		return !!p && !p.folded && !p.allIn && p.hand.length;
	}

	playerAt (idx) {
		return this.table.players[idx];
	}

	idxOf (playerId) {
		return this.table.players.findIndex(p => p.id === playerId);
	}

	// players still in the hand (not folded, holding cards — a mid-hand joiner sits out)
	liveIdxs () {
		return this.table.players.reduce((acc, p, i) => (p.folded || !p.hand.length ? acc : acc.concat(i)), []);
	}

	// players still able to take more chips
	activeIdxs () {
		return this.liveIdxs().filter(i => !this.table.players[i].allIn);
	}

	canAct (playerId) {
		let idx = this.idxOf(playerId),
			p = this.table.players[idx];
		return !!p && this.current === idx && !p.folded && !p.allIn;
	}

	// legal actions + raise range for the current actor
	legal (playerId) {
		let idx = this.idxOf(playerId),
			p = this.table.players[idx],
			toCall = this.potMin - p.wager,
			maxTotal = p.chips + p.wager;

		// fold needs no key of its own: it is always legal for the actor, and
		// the client draws the Fold button off this object's presence alone
		return {
			"check": toCall <= 0,
			"call": toCall > 0 && p.chips > 0,
			// any amount above potMin can be raised to, even a short all-in shove —
			// act() enforces "at least a min raise, unless it is all-in"
			"raise": maxTotal > this.potMin,
			"callAmount": Math.max(0, Math.min(toCall, p.chips)),
			"raiseTo": Math.min(maxTotal, this.potMin + this.minRaise),
			"raiseMax": maxTotal
		};
	}

	// apply an action for the current actor; returns false when illegal
	act (playerId, action, amount) {
		if(!this.canAct(playerId)) return false;

		let p = this.playerAt(this.current),
			toCall = this.potMin - p.wager,
			maxTotal = p.chips + p.wager;

		switch(action) {
			case "fold":
				p.folded = true;
				p.fold();
				break;
			case "check":
				if(toCall > 0) return false;
				break;
			case "call":
				if(toCall <= 0) return false;
				p.setWager(p.wager + Math.min(toCall, p.chips));
				break;
			case "raise": {
				// amount = total wager target; defaults to the minimum raise
				let target = (typeof amount === "number") ? amount : this.potMin + this.minRaise,
					oldPotMin = this.potMin,
					increment = target - oldPotMin;

				if(target <= oldPotMin || target > maxTotal) return false;
				// short of a min raise and not all-in: illegal
				if(increment < this.minRaise && target < maxTotal) return false;

				p.setWager(target);
				this.potMin = p.wager;
				if(increment >= this.minRaise) {
					this.minRaise = increment;
					this.reopen();
				}
				break;
			}
			default:
				return false;
		}

		this.hasActed[this.current] = true;
		this.advance();
		return true;
	}

	// a full raise reopens the action for everyone else still able to act
	reopen () {
		for(let i of this.activeIdxs()) {
			if(i !== this.current) this.hasActed[i] = false;
		}
	}

	// move the turn to the next player who can act
	advance () {
		let len = this.table.players.length;
		for(let step = 1; step <= len; step++) {
			let idx = (this.current + step) % len;
			if(this.ableAt(idx)) {
				this.current = idx;
				return;
			}
		}
	}

	// street complete: nobody left to act, or every active player matched and acted.
	// note: a lone active player who is still unmatched keeps the street alive —
	// they face a decision (call/fold) against the all-in bets.
	done () {
		let active = this.activeIdxs();
		if(active.length === 0) return true;
		return active.every(i => this.hasActed[i] && this.playerAt(i).wager === this.potMin);
	}
}

module.exports = { Betting: Betting };