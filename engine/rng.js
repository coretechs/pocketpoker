// engine/rng.js — RNG sources for shuffles, injectable for deterministic replays.
// An RNG is a plain object exposing nextInt(max) -> integer in [0, max).
const crypto = require("node:crypto");

// production default: node's crypto CSPRNG (unchanged behaviour)
const cryptoRng = {
	nextInt (max) {
		return crypto.randomInt(max);
	},
	// no stream state to restore: a seeded source carries one, the crypto
	// default does not (replays key off the state, so an unseeded hand has
	// nothing to record against)
	state () {
		return null;
	}
};

// mulberry32: small, fast PRNG; fully deterministic for a given seed. An
// optional initial state starts the stream from there — the state the
// generator will reach on its next turn — so a record can resume mid-stream,
// coerced the way the seed is. The returned function carries state(): the
// generator's current uint32.
function mulberry32 (seed, initial) {
	let state = (initial === undefined || initial === null) ? seed : Number(initial) >>> 0;
	let next = function () {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	next.state = () => state;
	return next;
}

// createRng: seed undefined/null -> the crypto default; otherwise a seeded
// mulberry32 source. The seed is coerced to a uint32, so strings, floats and
// negative numbers all work ("abc" and NaN become 0). An optional state
// replaces the natural seed start, coerced the same way — the source picks
// the stream up exactly there: the record/replay hinge.
function createRng (seed, state) {
	if(seed === undefined || seed === null) return cryptoRng;

	let next = mulberry32(Number(seed) >>> 0, state);
	return {
		nextInt (max) {
			return Math.floor(next() * max);
		},
		// raw float in [0, 1), exposed for tests and future use
		float () {
			return next();
		},
		// the stream's current uint32 state, for the record to carry
		state () {
			return next.state();
		}
	};
}

module.exports = {
	cryptoRng: cryptoRng,
	createRng: createRng
};