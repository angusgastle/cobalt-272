/** Small deterministic CPU noise helpers used to lay out the lake. */

export const mulberry32 = (seed: number) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const hash2 = (ix: number, iy: number, seed: number) => {
	let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2147483647);
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const fade = (t: number) => t * t * (3 - 2 * t);

/** Value noise in 0..1. */
export const vnoise = (x: number, y: number, seed = 0) => {
	const ix = Math.floor(x);
	const iy = Math.floor(y);
	const fx = fade(x - ix);
	const fy = fade(y - iy);
	const a = hash2(ix, iy, seed);
	const b = hash2(ix + 1, iy, seed);
	const c = hash2(ix, iy + 1, seed);
	const d = hash2(ix + 1, iy + 1, seed);
	return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
};

/** Fractal value noise in 0..1. */
export const fbm = (x: number, y: number, seed = 0, octaves = 4) => {
	let sum = 0;
	let amp = 0.5;
	let norm = 0;
	let fx = x;
	let fy = y;
	for (let i = 0; i < octaves; i++) {
		sum += vnoise(fx, fy, seed + i * 17) * amp;
		norm += amp;
		amp *= 0.5;
		fx = fx * 2.03 + 11.7;
		fy = fy * 2.03 - 5.3;
	}
	return sum / norm;
};

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, v: number) => {
	const t = clamp01((v - e0) / (e1 - e0));
	return t * t * (3 - 2 * t);
};
