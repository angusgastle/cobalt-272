import {
	cos,
	Fn,
	float,
	instancedArray,
	instanceIndex,
	int,
	ivec2,
	mix,
	select,
	sin,
	texture,
	textureStore,
	uint,
	uniform,
	uvec2,
	vec2,
	vec4,
} from "three/tsl";
import {
	type ComputeNode,
	HalfFloatType,
	LinearFilter,
	type Node,
	StorageTexture,
	Vector2,
	type WebGPURenderer,
} from "three/webgpu";

import type { FloatNode, Vec2Node } from "./types";

/**
 * The boat's wake, simulated: the water the hull pushes out of the way.
 *
 * The hull presses on the lake with its own weight, spread over the part
 * of its bottom that is in the water (Havelock's moving pressure patch).
 * The surface answers as deep water does, every wavelength travelling at
 * its own speed (omega^2 = g k), which is the whole of why a wake has the
 * shape it has: the hollow the hull sits in, the hole left behind the
 * transom, the hump where that hole closes, the two feathered arms and the
 * long waves that follow between them. None of those is drawn; they are what
 * is left when a weight is dragged across this water. A heavier boat
 * (ballast) presses harder and gets a bigger wave with no other change.
 *
 * Each frame the height and the velocity potential go through a forward
 * FFT, every wave is advanced exactly by its own frequency, and an inverse
 * FFT brings the surface back. The window slides with the boat in whole
 * cells; a sponge round its edge swallows waves before the FFT can wrap
 * them round.
 *
 * Foam is kept in the same window: laid where the surface is steep enough
 * to break, along the hull's waterline and in the propellers' wash, and left
 * to fade where it lies (the water of a wake does not travel with the boat).
 */

const G = 9.81;

/** The hull's waterline: metres forward of amidships of the stem and transom. */
export const HULL_STEM = 3.7;
export const HULL_TRANSOM = -3.5;
/** Draught at the keel, at rest and unladen, metres. */
const KEEL = 0.42;

/** Half the hull's beam where it cuts the still water, `a` metres forward of amidships. */
export const hullHalfBeam = (a: number) =>
	1.165 * (1 - Math.min(1, Math.max(0, (a + 0.6) / 4.3)) ** 1.25) + 0.03;

const smooth = (lo: number, hi: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
	return t * t * (3 - 2 * t);
};

/** How deep the keel runs along the hull, before the cuts at stem and transom. */
const keelLine = (a: number) => KEEL * (1 - Math.min(1, Math.max(0, (a - 0.5) / 3.2)) ** 2);

/**
 * How far the still, unladen hull reaches below the waterline at a point
 * (`a` metres forward of amidships, `s` to starboard): a deep V, full aft
 * and fine at the bow. The surface under a floating hull is pressed down
 * by exactly this much, so the boat reads its own attitude from the
 * simulated surface plus this.
 */
export const hullDraft = (a: number, s: number) => {
	if (a > HULL_STEM || a < HULL_TRANSOM - 0.2) return 0;
	const section = Math.max(0, 1 - Math.abs(s) / hullHalfBeam(a));
	return (
		keelLine(a) *
		section *
		smooth(HULL_TRANSOM - 0.2, HULL_TRANSOM + 0.2, a) *
		smooth(HULL_STEM, HULL_STEM - 0.8, a)
	);
};

/**
 * Volume under the waterline with the bottom wet as far forward as `wet`:
 * of the hull's own V, and of a slab one metre thick over the same
 * waterplane, thicker aft by `bias` (which is how added weight sinks it).
 */
const displaced = (wet: number, bias: number) => {
	let hull = 0;
	let slab = 0;
	const steps = 56;
	const da = (HULL_STEM - HULL_TRANSOM + 0.4) / steps;
	for (let i = 0; i < steps; i++) {
		const a = HULL_TRANSOM - 0.2 + (i + 0.5) * da;
		const cut = smooth(HULL_TRANSOM - 0.2, HULL_TRANSOM + 0.2, a) * smooth(wet, wet - 0.8, a) * da;
		hull += keelLine(a) * hullHalfBeam(a) * cut;
		slab += 2 * hullHalfBeam(a) * (1 + bias * Math.min(1, Math.max(0, (0.5 - a) / 4))) * cut;
	}
	return { hull, slab };
};
const REST_VOLUME = displaced(HULL_STEM, 0).hull;

export interface HullState {
	x: number;
	z: number;
	heading: number;
	/** Water in the ballast tanks, cubic metres (a tonne each). */
	ballast: number;
	/** How far forward of amidships the bottom is wet: the stem at rest, well aft on the plane. */
	wet: number;
	/** How much more of the ballast sits aft (the tanks are in the stern). */
	bias: number;
	/** -1..1: weight carried to port (negative) or starboard, banking into a turn. */
	lean: number;
	/** Speed through the water, m/s, and how hard the propellers are working (0..1). */
	speed: number;
	wash: number;
}

export interface WakeSim {
	/** World size of the window, in metres, and cells along each side. */
	readonly size: number;
	readonly cells: number;
	/** The window's corner (smallest x, z) in world space, as a uniform. */
	readonly origin: { value: Vector2 };
	/** Height of the wake above the still lake at a world xz position. */
	heightNode: (xz: Vec2Node) => FloatNode;
	/** Its slope (dh/dx, dh/dz). */
	slopeAt: (xz: Vec2Node) => Vec2Node;
	/** White water (x) and bubbles under the surface (y), each 0..1 or a little over. */
	foamAt: (xz: Vec2Node) => Vec2Node;
	/** Where the hull is and how it presses on the water, for this frame. */
	setHull: (hull: HullState) => void;
	/** Start again from still water with the hull settled in it. */
	reset: () => void;
	/** How many points `setProbe` can hold. */
	readonly probes: number;
	/** Ask for the wake's height at a world position, every frame from now on. */
	setProbe: (index: number, x: number, z: number) => void;
	/** The height last read back at that probe (a frame or two old), metres. */
	probe: (index: number) => number;
	update: (renderer: WebGPURenderer, dt: number) => void;
	/** The whole height field and its corner, read back: for measuring, not for every frame. */
	snapshot: (renderer: WebGPURenderer) => Promise<{ x: number; z: number; heights: Float32Array }>;
	dispose: () => void;
}

const PROBES = 24;
/** Half the wavenumber of the wake's steep waves (about 5 m long), per metre. */
const STOKES = 0.55;
/** The height drawn for a height solved (see `steepened` below). */
export const shownHeight = (h: number) => {
	const c = Math.min(1.2, Math.max(-1.2, h));
	return c + c * c * STOKES;
};

export const createWakeSim = (size = 84, N = 256): WakeSim => {
	const stages = Math.log2(N);
	if (!Number.isInteger(stages)) throw new Error("wake sim size must be a power of two");
	const count = N * N;
	const cell = size / N;
	const cells = uint(N);
	const half = uint(N / 2);

	// Height and potential, in space; and the two buffers the FFT works in.
	const state = instancedArray(count, "vec2");
	const bufferA = instancedArray(count, "vec2");
	const bufferB = instancedArray(count, "vec2");
	// White water and bubbles, ping-ponged so the window can slide.
	const foamA = instancedArray(count, "vec2");
	const foamB = instancedArray(count, "vec2");

	const makeTexture = () => {
		const t = new StorageTexture(N, N);
		t.type = HalfFloatType;
		t.magFilter = LinearFilter;
		t.minFilter = LinearFilter;
		t.generateMipmaps = false;
		return t;
	};
	// Two textures, one for each shader stage that reads the wake (the water's
	// fragment shader is at the limit of sixteen textures as it is).
	/** R: height. For the vertex stage, which moves the surface. */
	const surface = makeTexture();
	/** R, G: slope in x and z. B: white water. A: bubbles. For the fragment stage. */
	const detail = makeTexture();

	const originValue = new Vector2(-1e5, -1e5);
	const origin = uniform(originValue);
	const shift = uniform(ivec2(0, 0));
	const dtU = uniform(1 / 60);
	const resetU = uniform(1);
	const hullPos = uniform(new Vector2(0, 0));
	const hullForward = uniform(new Vector2(0, -1));
	const hullGain = uniform(1);
	const slabDepth = uniform(0);
	const hullWet = uniform(HULL_STEM);
	const hullBias = uniform(0);
	const hullLean = uniform(0);
	const hullSpeed = uniform(0);
	const hullWash = uniform(0);

	const worldOf = (x: Node<"uint">, y: Node<"uint">) =>
		vec2(float(x), float(y)).add(0.5).mul(cell).add(origin);

	/** A world position in the hull's own frame: metres forward and to starboard. */
	const hullFrame = (world: Node<"vec2">) => {
		const d = world.sub(hullPos);
		const a = d.dot(hullForward);
		const s = d.dot(vec2(hullForward.y.negate(), hullForward.x));
		const beam = float(1).sub(a.add(0.6).div(4.3).clamp(0, 1).pow(1.25)).mul(1.165).add(0.03);
		return { a, s, beam };
	};

	/** The hull's press on the water here, as metres of water (see `hullDraft`). */
	const press = (world: Node<"vec2">) => {
		const { a, s, beam } = hullFrame(world);
		const keel = float(1).sub(a.sub(0.5).div(3.2).clamp(0, 1).pow(2)).mul(KEEL);
		const across = s.div(beam);
		const section = float(1).sub(across.abs()).max(0);
		const aft = a.smoothstep(HULL_TRANSOM - 0.2, HULL_TRANSOM + 0.2);
		const fore = float(1).sub(a.smoothstep(hullWet.sub(0.8), hullWet));
		const stern = hullBias.mul(float(0.5).sub(a).div(4).clamp(0, 1)).add(1);
		const side = hullLean.mul(across.clamp(-1, 1)).add(1);
		// Ballast sinks the whole waterplane, sides and all.
		const inside = float(1).sub(s.abs().smoothstep(beam.sub(0.15), beam.add(0.15)));
		return keel
			.mul(section)
			.mul(hullGain)
			.add(inside.mul(stern).mul(slabDepth))
			.mul(aft)
			.mul(fore)
			.mul(side);
	};

	const shifted = (x: Node<"uint">, y: Node<"uint">) => {
		const sx = x.toInt().add(shift.x);
		const sy = y.toInt().add(shift.y);
		const valid = sx
			.greaterThanEqual(int(0))
			.and(sx.lessThan(int(N)))
			.and(sy.greaterThanEqual(int(0)))
			.and(sy.lessThan(int(N)));
		const index = select(valid, sy, int(0))
			.mul(int(N))
			.add(select(valid, sx, int(0)))
			.toUint();
		return { valid, index };
	};

	// ── 1. Slide the window, swallow waves at its edge, press the hull in ──
	const prepare = Fn(() => {
		const x = instanceIndex.mod(cells);
		const y = instanceIndex.div(cells);
		const { valid, index } = shifted(x, y);
		const was = select(valid, state.element(index), vec2(0, 0));
		const depth = press(worldOf(x, y));
		const fx = float(x);
		const fy = float(y);
		const edge = fx
			.min(float(N - 1).sub(fx))
			.min(fy.min(float(N - 1).sub(fy)))
			.div(N * 0.1)
			.clamp(0, 1)
			.oneMinus();
		const sponge = edge.mul(edge).mul(dtU).mul(-4).exp();
		// Pressure drives the potential: d(phi)/dt = -g h - p / rho.
		const moved = vec2(was.x, was.y.sub(depth.mul(dtU).mul(G))).mul(sponge);
		bufferA
			.element(instanceIndex)
			.assign(select(resetU.greaterThan(0.5), vec2(depth.negate(), 0), moved));
	})().compute(count);

	// ── 2, 4. FFT: Stockham radix-2, rows then columns (as wave-spectrum.ts) ──
	const butterfly = (
		stage: number,
		vertical: boolean,
		sign: number,
		from: typeof bufferA,
		to: typeof bufferA
	) =>
		Fn(() => {
			const ns = 2 ** stage;
			const line = instanceIndex.div(half);
			const j = instanceIndex.mod(half);
			const at = (position: Node<"uint">) =>
				vertical ? position.mul(cells).add(line) : line.mul(cells).add(position);
			const a = from.element(at(j));
			const b = from.element(at(j.add(half)));
			const angle = float(j.mod(uint(ns))).mul((sign * Math.PI) / ns);
			const c = cos(angle);
			const s = sin(angle);
			const tw = vec2(b.x.mul(c).sub(b.y.mul(s)), b.x.mul(s).add(b.y.mul(c)));
			const d = j
				.div(uint(ns))
				.mul(uint(ns * 2))
				.add(j.mod(uint(ns)));
			to.element(at(d)).assign(a.add(tw));
			to.element(at(d.add(uint(ns)))).assign(a.sub(tw));
		})().compute(count / 2);

	// ── 3. Advance every wave by its own frequency ──
	const dk = (2 * Math.PI) / size;
	const advance = Fn(() => {
		const n = instanceIndex.mod(cells);
		const m = instanceIndex.div(cells);
		const kx = float(n)
			.sub(float(N).mul(n.greaterThanEqual(half).select(1, 0)))
			.mul(dk);
		const kz = float(m)
			.sub(float(N).mul(m.greaterThanEqual(half).select(1, 0)))
			.mul(dk);
		const k2 = kx.mul(kx).add(kz.mul(kz));
		const k = k2.sqrt().max(1e-6);
		// The transform of (h + i phi) holds both; the mirror cell separates them.
		const mirror = cells.sub(m).mod(cells).mul(cells).add(cells.sub(n).mod(cells));
		const c = bufferA.element(instanceIndex);
		const cm = bufferA.element(mirror);
		const h = vec2(c.x.add(cm.x), c.y.sub(cm.y)).mul(0.5);
		const p = vec2(c.y.add(cm.y), cm.x.sub(c.x)).mul(0.5);
		const omega = k.mul(G).sqrt();
		const co = cos(omega.mul(dtU));
		const si = sin(omega.mul(dtU));
		// Short waves die quickly (and the grid cannot hold them); the mean
		// level never moves. The 1 / N^2 of the inverse transform is folded in.
		const keep = k2
			.mul(dtU)
			.mul(-0.004)
			.exp()
			.mul(k2.greaterThan(1e-9).select(1 / count, 0));
		const h2 = h
			.mul(co)
			.add(p.mul(k.div(G).sqrt().mul(si)))
			.mul(keep);
		const p2 = p
			.mul(co)
			.sub(h.mul(float(G).div(k).sqrt().mul(si)))
			.mul(keep);
		bufferB.element(instanceIndex).assign(vec2(h2.x.sub(p2.y), h2.y.add(p2.x)));
	})().compute(count);

	// ── 5. Keep the result, lay and fade the foam, write the textures ──
	const finish = (foamFrom: typeof foamA, foamTo: typeof foamA) =>
		Fn(() => {
			const x = instanceIndex.mod(cells);
			const y = instanceIndex.div(cells);
			const now = bufferB.element(instanceIndex);
			state.element(instanceIndex).assign(now);
			const last = uint(N - 1);
			// The waves are solved as small ones, which are sinusoids; waves this
			// steep are not. To second order (Stokes) a crest stands taller and
			// sharper and a trough lies shallower and flatter, by k a^2 / 2.
			const steepened = (h: Node<"float">) => {
				const c = h.clamp(-1.2, 1.2);
				return c.add(c.mul(c).mul(STOKES));
			};
			const at = (ix: Node<"uint">, iy: Node<"uint">) =>
				steepened(bufferB.element(iy.mul(cells).add(ix)).x);
			const shown = steepened(now.x);
			const one = uint(1);
			const xl = select(x.equal(uint(0)), x, x.sub(one));
			const xr = select(x.equal(last), x, x.add(one));
			const yd = select(y.equal(uint(0)), y, y.sub(one));
			const yu = select(y.equal(last), y, y.add(one));
			const gx = at(xr, y)
				.sub(at(xl, y))
				.div(2 * cell);
			const gz = at(x, yu)
				.sub(at(x, yd))
				.div(2 * cell);
			textureStore(surface, uvec2(x, y), vec4(shown, 0, 0, 1));

			const { valid, index } = shifted(x, y);
			const was = select(valid, foamFrom.element(index), vec2(0, 0));
			const { a, s, beam } = hullFrame(worldOf(x, y));
			const side = s.abs();
			const pace = hullSpeed.div(5).clamp(0, 1);
			// A crest sharp and tall enough to break: its top is where the
			// surface curves over hardest. The faces either side stay clean.
			const curve = at(xl, y)
				.add(at(xr, y))
				.add(at(x, yd))
				.add(at(x, yu))
				.sub(shown.mul(4))
				.div(-cell * cell);
			const breaking = curve.smoothstep(0.45, 1.5).mul(shown.smoothstep(0.1, 0.3));
			// Thrown off the hull where its side cuts the surface, most from
			// the wet forward edge of the bottom back to the transom.
			const along = a
				.smoothstep(HULL_TRANSOM - 0.3, HULL_TRANSOM + 0.3)
				.mul(float(1).sub(a.smoothstep(hullWet.sub(0.3), hullWet.add(0.5))));
			const chine = side
				.smoothstep(beam.sub(0.3), beam)
				.mul(float(1).sub(side.smoothstep(beam.add(0.15), beam.add(0.75))))
				.mul(along)
				.mul(pace);
			// The propellers' wash, boiling up just behind the transom.
			const wash = float(1)
				.sub(a.smoothstep(HULL_TRANSOM - 0.15, HULL_TRANSOM + 0.35))
				.mul(a.smoothstep(HULL_TRANSOM - 3.2, HULL_TRANSOM - 1.2))
				.mul(float(1).sub(side.smoothstep(0.25, 1.15)))
				.mul(hullWash);
			const white = was.x
				.mul(dtU.mul(-1 / 1.3).exp())
				.add(breaking.mul(2.4).add(chine.mul(1.6)).add(wash.mul(3.2)).mul(dtU))
				.min(1.4);
			const bubbles = was.y
				.mul(dtU.mul(-1 / 8.5).exp())
				.add(breaking.mul(0.5).add(chine.mul(0.5)).add(wash.mul(4)).mul(dtU))
				.min(1.2);
			const laid = select(resetU.greaterThan(0.5), vec2(0, 0), vec2(white, bubbles));
			foamTo.element(instanceIndex).assign(laid);
			textureStore(detail, uvec2(x, y), vec4(gx, gz, laid.x, laid.y));
		})().compute(count);

	const head: ComputeNode[] = [prepare];
	let from = bufferA;
	let to = bufferB;
	for (const vertical of [false, true]) {
		for (let stage = 0; stage < stages; stage++) {
			head.push(butterfly(stage, vertical, -1, from, to));
			[from, to] = [to, from];
		}
	}
	// An even number of passes: the transform is back in bufferA.
	head.push(advance);
	from = bufferB;
	to = bufferA;
	for (const vertical of [false, true]) {
		for (let stage = 0; stage < stages; stage++) {
			head.push(butterfly(stage, vertical, 1, from, to));
			[from, to] = [to, from];
		}
	}
	const finishes = [finish(foamA, foamB), finish(foamB, foamA)];

	// ── Probes: a few heights read back for the boat and the camera ──
	const probeAt = instancedArray(new Float32Array(PROBES * 2), "vec2");
	const probeOut = instancedArray(new Float32Array(PROBES), "float");
	const probePass = Fn(() => {
		const f = probeAt.element(instanceIndex).sub(origin).div(cell).sub(0.5);
		const inside = f.x
			.greaterThanEqual(0)
			.and(f.y.greaterThanEqual(0))
			.and(f.x.lessThan(N - 1))
			.and(f.y.lessThan(N - 1));
		const g = f.clamp(0, N - 1.001);
		const i = g.x.floor().toUint();
		const j = g.y.floor().toUint();
		const t = g.fract();
		const at = (ix: Node<"uint">, iy: Node<"uint">) => state.element(iy.mul(cells).add(ix)).x;
		const one = uint(1);
		const low = mix(at(i, j), at(i.add(one), j), t.x);
		const high = mix(at(i, j.add(one)), at(i.add(one), j.add(one)), t.x);
		probeOut.element(instanceIndex).assign(select(inside, mix(low, high, t.y), 0));
	})().compute(PROBES);
	// The whole frame's work, in one submission.
	const frames = finishes.map((finished) => [...head, finished, probePass]);
	const probePositions = probeAt.value.array as Float32Array;
	const probeHeights = new Float32Array(PROBES);
	let reading = false;

	const sample = (xz: Vec2Node, map: StorageTexture) => {
		const uv = xz.sub(origin).div(size);
		// The sponge has already flattened the edge; this only hides the cut.
		const border = uv.x.min(uv.x.oneMinus()).min(uv.y.min(uv.y.oneMinus())).mul(14).clamp(0, 1);
		return { value: texture(map, uv), border };
	};

	let hull: HullState | null = null;
	let ox = 0;
	let oz = 0;
	let placed = false;
	let wantReset = true;
	let flip = false;
	// Asleep once the water has settled round a boat that is not moving.
	let awakeFor = 3;
	let lastX = 1e9;
	let lastZ = 1e9;
	let lastBallast = -1;

	return {
		size,
		cells: N,
		origin,
		heightNode: (xz) => {
			const { value, border } = sample(xz, surface);
			return value.r.mul(border) as FloatNode;
		},
		slopeAt: (xz) => {
			const { value, border } = sample(xz, detail);
			return value.rg.mul(border) as Vec2Node;
		},
		foamAt: (xz) => {
			const { value, border } = sample(xz, detail);
			return value.ba.mul(border) as Vec2Node;
		},
		setHull: (next) => {
			hull = next;
		},
		reset: () => {
			wantReset = true;
		},
		probes: PROBES,
		setProbe: (index, x, z) => {
			probePositions[index * 2] = x;
			probePositions[index * 2 + 1] = z;
		},
		probe: (index) => probeHeights[index],
		update: (renderer, dt) => {
			if (!hull || dt <= 0) return;
			const moved = Math.hypot(hull.x - lastX, hull.z - lastZ);
			if (moved > 0.04 || Math.abs(hull.ballast - lastBallast) > 0.002 || hull.speed > 0.05) {
				awakeFor = 14;
				lastX = hull.x;
				lastZ = hull.z;
				lastBallast = hull.ballast;
			}
			// A jump (back to the mooring) cannot be slid to: start afresh there.
			if (placed && moved > size * 0.25) wantReset = true;
			if (awakeFor <= 0 && !wantReset) return;
			awakeFor -= dt;

			// The window sits with the boat a little ahead of its middle at
			// speed, since the wake is all astern.
			const fx = -Math.sin(hull.heading);
			const fz = -Math.cos(hull.heading);
			const back = Math.min(1, Math.abs(hull.speed) / 6) * size * 0.2;
			const cx = Math.round((hull.x - fx * back) / cell) * cell - size / 2;
			const cz = Math.round((hull.z - fz * back) / cell) * cell - size / 2;
			if (!placed || wantReset) {
				ox = cx;
				oz = cz;
				shift.value.set(0, 0);
				placed = true;
			} else {
				// At most a few cells a frame, so turning the boat round swings
				// the window over a second or so rather than jumping.
				const limit = 6;
				const sx = Math.max(-limit, Math.min(limit, Math.round((cx - ox) / cell)));
				const sz = Math.max(-limit, Math.min(limit, Math.round((cz - oz) / cell)));
				ox += sx * cell;
				oz += sz * cell;
				shift.value.set(sx, sz);
			}
			originValue.set(ox, oz);

			dtU.value = Math.min(dt, 1 / 20);
			resetU.value = wantReset ? 1 : 0;
			hullPos.value.set(hull.x, hull.z);
			hullForward.value.set(fx, fz);
			hullWet.value = hull.wet;
			hullBias.value = hull.bias;
			hullLean.value = hull.lean;
			const volume = displaced(hull.wet, hull.bias);
			hullGain.value = REST_VOLUME / volume.hull;
			slabDepth.value = hull.ballast / volume.slab;
			hullSpeed.value = Math.abs(hull.speed);
			hullWash.value = hull.wash;

			probeAt.value.needsUpdate = true;
			renderer.compute(frames[flip ? 1 : 0]);
			flip = !flip;
			wantReset = false;

			if (!reading) {
				reading = true;
				renderer
					.getArrayBufferAsync(probeOut.value)
					.then((data) => {
						probeHeights.set(new Float32Array(data as ArrayBuffer, 0, PROBES));
					})
					.catch(() => {})
					.finally(() => {
						reading = false;
					});
			}
		},
		snapshot: async (renderer) => {
			const [x, z] = [ox, oz];
			const data = new Float32Array(
				(await renderer.getArrayBufferAsync(state.value)) as ArrayBuffer
			);
			const heights = new Float32Array(count);
			for (let i = 0; i < count; i++) heights[i] = data[i * 2];
			return { x, z, heights };
		},
		dispose: () => {
			for (const pass of head) pass.dispose();
			for (const pass of finishes) pass.dispose();
			probePass.dispose();
			surface.dispose();
			detail.dispose();
		},
	};
};
