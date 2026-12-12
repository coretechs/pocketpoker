// engine/pots.js — side-pot construction from player commitments (pure)

// entries: [{ idx, total, folded }] — total chips committed by each player this hand
// returns [{ amount, level, eligible: [idx] }] main pot first; adjacent pots with
// the same eligibility are merged.
function buildPots (entries) {
	let levels = [...new Set(entries.filter(e => e.total > 0).map(e => e.total))]
		.sort((a, b) => a - b),
		pots = [],
		prev = 0;

	for(let level of levels) {
		let contributors = entries.filter(e => e.total >= level),
			amount = (level - prev) * contributors.length,
			eligible = entries.filter(e => e.total >= level && !e.folded).map(e => e.idx),
			last = pots[pots.length - 1];

		if(last && sameMembers(last.eligible, eligible)) last.amount += amount;
		else pots.push({ amount: amount, level: level, eligible: eligible });

		prev = level;
	}

	// a pot no live player can win (only folded commitments above it) folds into the pot below
	let merged = [];
	for(let p of pots) {
		if(!p.eligible.length && merged.length) merged[merged.length - 1].amount += p.amount;
		else merged.push(p);
	}
	return merged;
}

function sameMembers (a, b) {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

module.exports = { buildPots: buildPots };