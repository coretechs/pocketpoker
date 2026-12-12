// engine/rng.js — RNG sources for shuffles, injectable for deterministic replays.
// An RNG is a plain object exposing nextInt(max) -> integer in [0, max).
const crypto = require("node:crypto");

// production default: node's crypto CSPRNG (unchanged behaviour)
const cryptoRng = {
	nextInt (max) {
		return crypto.randomInt(max);
	}
};

// mulberry32: small, fast PRNG; fully deterministic for a given seed
function mulberry32 (seed) {
	let state = seed >>> 0;
	return function () {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// createRng: seed undefined/null -> the crypto default; otherwise a seeded
// mulberry32 source. The seed is coerced to a uint32, so strings, floats and
// negative numbers all work ("abc" and NaN become 0).
function createRng (seed) {
	if(seed === undefined || seed === null) return cryptoRng;

	let next = mulberry32(Number(seed) >>> 0);
	return {
		nextInt (max) {
			return Math.floor(next() * max);
		},
		// raw float in [0, 1), exposed for tests and future use
		float () {
			return next();
		}
	};
}

module.exports = {
	cryptoRng: cryptoRng,
	createRng: createRng
};