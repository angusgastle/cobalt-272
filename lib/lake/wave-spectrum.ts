import {
	cos,
	Fn,
	float,
	instancedArray,
	instanceIndex,
	sin,
	textureStore,
	uint,
	uvec2,
	vec2,
	vec4,
} from "three/tsl";
import {
	type ComputeNode,
	HalfFloatType,
	LinearFilter,
	LinearMipmapLinearFilter,
	type Node,
	RepeatWrapping,
	StorageTexture,
	type WebGPURenderer,
} from "three/webgpu";
import { mulberry32 } from "./noise";
import type { FloatUniform } from "./types";

/**
 * Wind chop from a wave spectrum, after Tessendorf: a field of small waves,
 * each travelling at its own deep-water speed (omega^2 = g k), summed by an
 * inverse FFT on the GPU every frame. Because every wavelength moves at its
 * own pace, highlights form, slide and break up the way sun glitter does on
 * real water, which a drifting texture cannot do.
 *
 * Only slopes are needed (the lake's surface is flat; waves are shading), so
 * the two slope fields go through one complex transform: dh/dx in the real
 * part and dh/dz in the imaginary part, which works because both are real.
 * The result lands in a tileable, mipmapped texture: R = dh/dx, G = dh/dz.
 */
export interface WaveSpectrum {
	/** Slopes over one tile, each component scaled to unit RMS; sample with world xz divided by `metres`. */
	texture: StorageTexture;
	metres: number;
	update: (renderer: WebGPURenderer) => void;
	dispose: () => void;
}

const G = 9.81;

export const createWaveSpectrum = (
	time: FloatUniform,
	options: {
		/** Cells per side: a power of two. */
		size: number;
		/** Tile width in metres. */
		metres: number;
		/** Direction the wind blows toward, radians from +x toward +z. */
		windHeading: number;
		/** Wind speed in m/s: sets where the spectrum peaks. */
		windSpeed: number;
		/** Waves longer than this (metres) are left to the other layers. */
		longest: number;
		/** Waves shorter than this (metres) are damped away. */
		shortest: number;
	}
): WaveSpectrum => {
	const { size: N, metres } = options;
	const count = N * N;
	const stages = Math.log2(N);
	if (!Number.isInteger(stages)) throw new Error("wave spectrum size must be a power of two");

	// ── Initial amplitudes h0(k), on the CPU, once ──────────
	// A Phillips spectrum: energy falling as k^-4 above a peak set by the
	// wind, spread mostly along the wind with a little in every direction,
	// high-passed so it does not repeat the swell and chop layers, and
	// damped below a few centimetres.
	const rand = mulberry32(911);
	const gauss = () => {
		const u = Math.max(1e-9, rand());
		const v = rand();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	};
	const L = (options.windSpeed * options.windSpeed) / G;
	const wx = Math.cos(options.windHeading);
	const wz = Math.sin(options.windHeading);
	const kLow = (2 * Math.PI) / options.longest;
	const damp = options.shortest / (2 * Math.PI);
	const kAt = (i: number) => ((2 * Math.PI) / metres) * (i < N / 2 ? i : i - N);
	const phillips = (kx: number, kz: number) => {
		const k = Math.hypot(kx, kz);
		if (k === 0) return 0;
		const along = (kx * wx + kz * wz) / k;
		// Downwind waves dominate; upwind ones are weak but present.
		const spread = 0.18 + along * along * (along < 0 ? 0.3 : 1);
		const highPass = 1 - Math.exp(-((k / kLow) ** 4));
		return (
			(Math.exp(-1 / (k * L) ** 2) / k ** 4) * spread * highPass * Math.exp(-((k * damp) ** 2))
		);
	};
	const h0 = new Float32Array(count * 2);
	for (let m = 0; m < N; m++) {
		for (let n = 0; n < N; n++) {
			const amplitude = Math.sqrt(phillips(kAt(n), kAt(m)) / 2);
			const i = (m * N + n) * 2;
			h0[i] = gauss() * amplitude;
			h0[i + 1] = gauss() * amplitude;
		}
	}
	// Each cell carries h0(k) and the conjugate of h0(-k), so the surface
	// stays real. Scaled so each slope component has unit RMS: the water
	// shader sets the strength.
	const pairs = new Float32Array(count * 4);
	let variance = 0;
	for (let m = 0; m < N; m++) {
		for (let n = 0; n < N; n++) {
			const i = m * N + n;
			const j = ((N - m) % N) * N + ((N - n) % N);
			pairs[i * 4] = h0[i * 2];
			pairs[i * 4 + 1] = h0[i * 2 + 1];
			pairs[i * 4 + 2] = h0[j * 2];
			pairs[i * 4 + 3] = -h0[j * 2 + 1];
			const power = h0[i * 2] ** 2 + h0[i * 2 + 1] ** 2 + h0[j * 2] ** 2 + h0[j * 2 + 1] ** 2;
			variance += (kAt(n) ** 2 + kAt(m) ** 2) * power;
		}
	}
	// `variance` is the sum over both components; half of it is each one's.
	const scale = 1 / Math.sqrt(variance / 2);
	for (let i = 0; i < pairs.length; i++) pairs[i] *= scale;

	const spectrum = instancedArray(pairs, "vec4");
	const bufferA = instancedArray(count, "vec2");
	const bufferB = instancedArray(count, "vec2");

	const slopes = new StorageTexture(N, N);
	slopes.type = HalfFloatType;
	slopes.wrapS = RepeatWrapping;
	slopes.wrapT = RepeatWrapping;
	slopes.magFilter = LinearFilter;
	// Mipmapped like the slope tile it replaces, so the far water calms
	// down instead of aliasing into noise.
	slopes.minFilter = LinearMipmapLinearFilter;
	slopes.generateMipmaps = true;
	slopes.anisotropy = 8;

	const half = uint(N / 2);
	const cells = uint(N);
	const dk = (2 * Math.PI) / metres;

	// ── Per frame: advance every wave to `time` ─────────────
	const evolve = Fn(() => {
		const n = instanceIndex.mod(cells);
		const m = instanceIndex.div(cells);
		const kx = float(n)
			.sub(float(N).mul(n.greaterThanEqual(half).select(1, 0)))
			.mul(dk);
		const kz = float(m)
			.sub(float(N).mul(m.greaterThanEqual(half).select(1, 0)))
			.mul(dk);
		const omega = kx.mul(kx).add(kz.mul(kz)).sqrt().mul(G).sqrt();
		const phase = omega.mul(time);
		const c = cos(phase);
		const s = sin(phase);
		const pair = spectrum.element(instanceIndex);
		// h = h0 e^{i w t} + conj(h0(-k)) e^{-i w t}
		const hr = pair.x.mul(c).sub(pair.y.mul(s)).add(pair.z.mul(c)).add(pair.w.mul(s));
		const hi = pair.x.mul(s).add(pair.y.mul(c)).sub(pair.z.mul(s)).add(pair.w.mul(c));
		// i kx h + i (i kz h): dh/dx lands in the real part, dh/dz in the imaginary.
		bufferA
			.element(instanceIndex)
			.assign(vec2(kx.mul(hi).add(kz.mul(hr)).negate(), kx.mul(hr).sub(kz.mul(hi))));
	})().compute(count);

	// ── Inverse FFT: Stockham radix-2, rows then columns ────
	// Each pass does one butterfly stage for every row (or column) at once,
	// reading one buffer and writing the other.
	const butterfly = (stage: number, vertical: boolean, from: typeof bufferA, to: typeof bufferA) =>
		Fn(() => {
			const ns = 2 ** stage;
			const line = instanceIndex.div(half);
			const j = instanceIndex.mod(half);
			const at = (position: Node<"uint">) =>
				vertical ? position.mul(cells).add(line) : line.mul(cells).add(position);
			const a = from.element(at(j));
			const b = from.element(at(j.add(half)));
			const angle = float(j.mod(uint(ns))).mul(Math.PI / ns);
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

	const passes: ComputeNode[] = [evolve];
	let from = bufferA;
	let to = bufferB;
	for (const vertical of [false, true]) {
		for (let stage = 0; stage < stages; stage++) {
			passes.push(butterfly(stage, vertical, from, to));
			[from, to] = [to, from];
		}
	}
	const result = from;
	passes.push(
		Fn(() => {
			const n = instanceIndex.mod(cells);
			const m = instanceIndex.div(cells);
			const slope = result.element(instanceIndex);
			textureStore(slopes, uvec2(n, m), vec4(slope.x, slope.y, 0, 1));
		})().compute(count)
	);

	return {
		texture: slopes,
		metres,
		update: (renderer) => {
			renderer.compute(passes);
			// The storage write fills only the top level.
			(
				renderer.backend as unknown as { generateMipmaps: (t: StorageTexture) => void }
			).generateMipmaps(slopes);
		},
		dispose: () => {
			slopes.dispose();
			for (const pass of passes) pass.dispose();
		},
	};
};
