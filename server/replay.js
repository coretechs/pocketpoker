// server/replay.js — re-run one recorded hand on a fresh Table.
//
// Pure: poker.js and the engine only, no I/O. The record carries the deck at
// the hand's start and the mulberry32 stream state with it, so the replay is
// a faithful re-run rather than a re-deal: the stream is restored to its
// state, the deck injected, the seats planted from the roster, and the
// engine-affecting events mirrored through the engine's own calls. A
// mid-hand eviction inside startHand reshuffles from the restored state
// exactly as the original did — nothing draws between the hand's capture and
// its blinds(). Structurally bad records throw; the admin's replay check
// deep-compares the outcome against the record's result.

const poker = require("../poker.js"),
	rng = require("../engine/rng.js");

function isArr (v) {
	return Array.isArray(v);
}

// the fields the replay reads, checked before anything is built: a bad
// record is a thrown error, not a half-run hand
function check (record) {
	if(!record || typeof record !== "object" || Array.isArray(record)) throw new Error("replay: not a record");
	if(typeof record.table !== "string") throw new Error("replay: record carries no table");
	if(typeof record.sb !== "number" || typeof record.bb !== "number") throw new Error("replay: record carries no blinds");
	if(!isFinite(record.seed) || !(record.state === null || isFinite(record.state))) throw new Error("replay: record carries no seed or state");
	if(!isArr(record.deck) || record.deck.length !== 52) throw new Error("replay: record's deck is not a deck");
	if(!isArr(record.roster) || !record.roster.every(r => r && typeof r.id === "string" && typeof r.name === "string")) throw new Error("replay: record's roster is not a roster");
	if(!isArr(record.events)) throw new Error("replay: record carries no events");
	if(!Number.isInteger(record.round) || record.round < 1) throw new Error("replay: record carries no round");
	if(!Number.isInteger(record.button) || record.button < 0) throw new Error("replay: record carries no button");
}

// the off-turn sit-out fold's own path (the room's setAway): the seat folds
// and the street repairs itself — via-turn folds arrive as action events, so
// the betting bookkeeping stays right
function offTurnFold (t, ev) {
	let p = t.getPlayer(ev.who);
	if(p && !p.folded) {
		p.fold();
		t.evaluateStreet();
	}
}

// replayHand(record) -> { board, hands, winners, pots, chips, stood }: the
// board and the players' raw hands (fold sentinels and sitter-out empties
// and all, seat order) as the re-run left them, the winners and the pots off
// the re-run's own payouts — the shapes the record's result and hands carry,
// for the deep-compare — and the money side: the surviving seats' stacks and
// the cash-outs the mid-hand stands carried off, so the conservation
// invariant has something to stand on (Σ chips + Σ stood is the roster's sum
// — the dead money and the payouts folding back into the same whole)
function replayHand (record) {
	check(record);

	let t = new poker.Table(record.table, { seed: record.seed, smallBlind: record.sb, bigBlind: record.bb });
	// the stream restored to the hand's start state; the constructor's own
	// shuffle (natural seed, fresh state) is overwritten wholesale below
	t.rng = rng.createRng(record.seed, record.state);
	t.deck = record.deck.slice();

	// seat the roster directly — not join(), whose name-clash check is noise
	// against a record that already settled with these seats
	for(let r of record.roster) {
		let p = new poker.Player(r.id, r.name);
		if(typeof r.chips === "number" && isFinite(r.chips)) p.chips = r.chips;
		p.away = !!r.away;
		t.players.push(p);
	}
	t.button = record.button;
	// the record's round is the DISPLAY hand number; the engine's round counts
	// the hands already settled, and startHand deals on the current one
	t.round = record.round - 1;
	if(Number.isInteger(record.level)) t.level = record.level;

	t.startHand();

	// the cash-outs: what each mid-hand stand carried off the table
	let stood = [];

	for(let ev of record.events) {
		if(t.handOver) break;
		if(ev.type === "action") t.act(ev.who, ev.action, ev.to === undefined || ev.to === null ? undefined : ev.to);
		else if(ev.type === "fold") offTurnFold(t, ev);
		else if(ev.type === "stand") {
			// stand() does not evaluate the street (the engine's own contract):
			// the caller does, while the hand lives — the dead-money path
			let p = t.getPlayer(ev.who);
			if(p) stood.push(p.chips);
			if(t.stand(ev.who) && !t.handOver) t.evaluateStreet();
		}
	}

	let winners = [ ...new Set(t.lastPayouts.reduce((acc, p) => acc.concat(p.winners), [])) ];
	return {
		board: t.cards.slice(),
		hands: t.players.map(p => p.hand.slice()),
		winners: winners,
		pots: t.lastPayouts,
		chips: t.players.map(p => p.chips),
		stood: stood
	};
}

module.exports = { replayHand: replayHand };