// engine/evaluator.js — pure hand evaluation (no I/O, no state)

const handRanks = {
	"Sitting out": -1,
	"Fold": 0,
	"High card": 1,
	"Pair": 2,
	"Two pair": 3,
	"Three of a kind": 4,
	"Straight": 5,
	"Flush": 6,
	"Full house": 7,
	"Four of a kind": 8,
	"Straight flush": 9
};

const pointMap = {
	"2": 1,
	"3": 2,
	"4": 4,
	"5": 8,
	"6": 16,
	"7": 32,
	"8": 64,
	"9": 128,
	"T": 256,
	"J": 512,
	"Q": 1024,
	"K": 2048,
	"A": 4096
};

// high-card point sums of every 5-card straight (wheel first, then 6-high … A-high)
const straights = [ 4111, 31, 62, 124, 248, 496, 992, 1984, 3968, 7936 ];

function rankHand (hand) {
	let handType = {
		"Fold": 0,
		"High card": 0,
		"Pair": 0,
		"Two pair": 0,
		"Three of a kind": 0,
		"Straight": 0,
		"Flush": 0,
		"Full house": 0,
		"Four of a kind": 0,
		"Straight flush": 0
	};

	let handSuit = {
		"H": 0,
		"D": 0,
		"C": 0,
		"S": 0
	};

	let handCount = {
		"2": 0,
		"3": 0,
		"4": 0,
		"5": 0,
		"6": 0,
		"7": 0,
		"8": 0,
		"9": 0,
		"T": 0,
		"J": 0,
		"Q": 0,
		"K": 0,
		"A": 0
	};

	if(!hand.length || hand[0] == "Fold") return hand;

	for(let i = 0; i < hand.length; i++) {
		handType["High card"] += pointMap[hand[i][0]];
		handCount[hand[i][0]]++;
		handSuit[hand[i][1]]++;
	}

	Object.entries(handSuit).forEach(suit => {
		if(suit[1] == 5) handType["Flush"] = handType["High card"];
	});

	Object.entries(handCount).forEach(count => {
		switch(count[1]) {
			case 2: handType["Pair"] ?
						handType["Two pair"] = [pointMap[count[0]], handType["Pair"][0], handType["Pair"][1] - (pointMap[count[0]] * 2)] :
					(handType["Three of a kind"] ?
						handType["Full house"] = [handType["Three of a kind"][0], (pointMap[count[0]] * 2)] :
						handType["Pair"] = [pointMap[count[0]], handType["High card"]-(pointMap[count[0]] * 2)]
					);
					break;
			// the Full house's pair component takes the higher of the two pair
			// candidates: the count loop walks rank codes ascending, Pair holds
			// the first (lower) pair and Two pair[0] the second (higher) — a
			// 6–7-card set with two pairs and trips would otherwise fill the
			// house with the lower pair. Pair alone (every call site today,
			// ≤5 cards) is untouched. Latent-belt: a pair walked after the
			// trips never reaches here (Two pair unset at the case), as it
			// never did before
			case 3: handType["Pair"] ? handType["Full house"] = [pointMap[count[0]], Math.max(handType["Pair"][0], handType["Two pair"] ? handType["Two pair"][0] : 0)] : handType["Three of a kind"] = [pointMap[count[0]], handType["High card"] - (pointMap[count[0]] * 3)];
					break;
			case 4: handType["Four of a kind"] = [pointMap[count[0]], handType["High card"] - (pointMap[count[0]] * 4)];
					break;
		}
	});

	if(straights.includes(handType["High card"])) {
		if(handType["High card"] == 4111) handType["High card"] = 15;
		handType["Straight"] = handType["High card"];
	}

	if(handType["Straight"] && handType["Flush"]) {
		handType["Straight flush"] = handType["High card"];
	}

	return Object.entries(handType).reverse().find(best => best[1] !== 0);
}

function bestRank (ranks) {
	if(!ranks.length) return [ ["Sitting out", -1], [] ];

	let ties = [],
		number = ranks.length - 1,
		best = ranks[number];

	let updateBest = index => {
		ties = [];
		number = index;
		best = ranks[number];
	};

	let compareScore = (idx, s, b, c) => {
		if(s > b) updateBest(idx);
		else if(s == b) c();
	};

	for(let i = 0; i < ranks.length - 1; i++) {
		let rank = ranks[i][0],
			score = ranks[i][1];

		compareScore(i, handRanks[rank], handRanks[best[0]], () => {
			switch(rank) {
				case "Sitting out":
				case "Fold":
				case "High card":
				case "Straight":
				case "Flush":
				case "Straight flush":
					compareScore(i, score, best[1], () => ties.push(i));
					break;
				case "Pair":
				case "Three of a kind":
				case "Full house":
				case "Four of a kind":
					compareScore(i, score[0], best[1][0], () =>
						compareScore(i, score[1], best[1][1], () => ties.push(i))
					);
					break;
				case "Two pair":
					compareScore(i, score[0], best[1][0], () =>
						compareScore(i, score[1], best[1][1], () =>
							compareScore(i, score[2], best[1][2], () => ties.push(i))
						)
					);
					break;
			}
		});
	}
	return [best, ties.concat(number)];
}

// every 5-card combination of arr (C(n,5)); returns [] when n < 5
function getCombos (arr) {
	let combos = [],
		ln = arr.length;
	for(let i = 0; i < ln; i++) {
		for(let j = i + 1; j < ln; j++) {
			for(let k = j + 1; k < ln; k++) {
				for(let l = k + 1; l < ln; l++) {
					for(let m = l + 1; m < ln; m++) {
						combos.push([arr[i], arr[j], arr[k], arr[l], arr[m]]);
					}
				}
			}
		}
	}
	return combos;
}

// the display vocabulary: a rank code's spoken name, its value for
// high-card and straight purposes, and the spoken name of a value

const CODE_NAMES = { "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7", "8": "8", "9": "9", "T": "10", "J": "J", "Q": "Q", "K": "K", "A": "A" };
const CODE_VALUES = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "T": 10, "J": 11, "Q": 12, "K": 13, "A": 14 };
const VALUE_NAMES = { 2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9", 10: "Ten", 11: "Jack", 12: "Queen", 13: "King", 14: "Ace" };

// the high card of the best straight among values — five consecutive, the
// wheel reading 5-high (its ace counts low as well); 0 when none lies in them
function straightHigh (values) {
	let vals = [ ...new Set(values) ];
	if(vals.includes(14)) vals.push(1);
	vals.sort((a, b) => b - a);
	for(let i = 0; i <= vals.length - 5; i++) {
		if(vals[i] - vals[i + 4] === 4) return vals[i];
	}
	return 0;
}

// a hand in words, the way poker speaks it — the result line's detail: the
// winner's cards (hole and board) phrased as "Pair of 8's", "Ace-high
// flush", "8's full of 4's", "Ace high". The best five of the set rank
// first; a set that won't phrase (an empty hand, a fold's sentinel, a rank
// from some future day) falls back to its bare rank name.
function describeHand (cards) {
	let set = (cards || []).filter(c => c && CODE_VALUES[c[0]] !== undefined),
		best = set.length >= 5 ? bestRank(getCombos(set).map(rankHand))[0]
				: set.length ? bestRank([ rankHand(set) ])[0]
				: [ "Sitting out", -1 ],
		rank = best[0],
		counts = new Map(),
		bySuit = { H: [], D: [], C: [], S: [] },
		values = [];

	for(let c of set) {
		counts.set(c[0], (counts.get(c[0]) || 0) + 1);
		bySuit[c[1]].push(CODE_VALUES[c[0]]);
		values.push(CODE_VALUES[c[0]]);
	}

	// the one suit carrying five or more cards phrases a flush's high card
	let flush = Object.keys(bySuit).find(suit => bySuit[suit].length >= 5),
		// the rank codes by count then value — pairs, trips, and quads in
		// playing order, so a full house reads trips over pair (and two
		// trips read the higher as the trips), and two pair its upper pair
		ordered = [ ...counts ].sort((a, b) => b[1] - a[1] || CODE_VALUES[b[0]] - CODE_VALUES[a[0]]),
		plural = code => CODE_NAMES[code] + "'s";

	switch(rank) {
		case "Straight flush": return VALUE_NAMES[straightHigh(flush ? bySuit[flush] : [])] + "-high straight flush";
		case "Four of a kind": return "Four " + plural(ordered.find(e => e[1] === 4)[0]);
		case "Full house": return plural(ordered[0][0]) + " full of " + plural(ordered[1][0]);
		case "Flush": return VALUE_NAMES[Math.max(...bySuit[flush])] + "-high flush";
		case "Straight": return VALUE_NAMES[straightHigh(values)] + "-high straight";
		case "Three of a kind": return "Three " + plural(ordered[0][0]);
		case "Two pair": {
			let top = ordered.filter(e => e[1] >= 2).slice(0, 2);
			return "Two pair, " + plural(top[0][0]) + " and " + plural(top[1][0]);
		}
		case "Pair": return "Pair of " + plural(ordered[0][0]);
		case "High card": return VALUE_NAMES[Math.max(...values)] + " high";
		default: return rank;
	}
}

module.exports = {
	rankHand: rankHand,
	bestRank: bestRank,
	getCombos: getCombos,
	describeHand: describeHand,
	handRanks: handRanks
};