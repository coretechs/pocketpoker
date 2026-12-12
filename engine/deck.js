// engine/deck.js — pure deck utilities (no I/O, no state)
const crypto = require("node:crypto");

const cards = [
	"2H", "3H", "4H", "5H", "6H", "7H", "8H", "9H", "TH", "JH", "QH", "KH", "AH",
	"2D", "3D", "4D", "5D", "6D", "7D", "8D", "9D", "TD", "JD", "QD", "KD", "AD",
	"2C", "3C", "4C", "5C", "6C", "7C", "8C", "9C", "TC", "JC", "QC", "KC", "AC",
	"2S", "3S", "4S", "5S", "6S", "7S", "8S", "9S", "TS", "JS", "QS", "KS", "AS"
];

// shuffleDeck takes an optional RNG source (see engine/rng.js) with
// nextInt(max); without one it falls back to the crypto CSPRNG.
function shuffleDeck (deck, rng) {
	let unshuffled = [...deck],
		shuffled = [];

	for(let i = unshuffled.length; i > 0; i--) {
		let rand = rng ? rng.nextInt(i) : crypto.randomInt(i);
		shuffled.push(unshuffled.splice(rand, 1)[0]);
	}
	return shuffled;
}

function drawHand (deck, count) {
	return deck.splice(0, count);
}

module.exports = {
	cards: cards,
	shuffleDeck: shuffleDeck,
	drawHand: drawHand
};