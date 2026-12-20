import {
	DataTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	NoColorSpace,
	RepeatWrapping,
	RGBAFormat,
	UnsignedByteType,
} from "three/webgpu";
import { mulberry32 } from "./noise";

/**
 * A small tileable noise texture, sampled by the ground and rock
 * materials in place of per-pixel procedural noise (which cost most of
 * the frame at retina sizes).
 *
 * R: soft fractal noise        G: cell distance, 10 cells per tile
 * B: a second fractal noise    A: cell distance, 7 cells per tile
 */
export const createNoiseTexture = (size = 256) => {
	const rand = mulberry32(1234);

	const lattice = (period: number) => {
		const values = new Float32Array(period * period);
		for (let i = 0; i < values.length; i++) values[i] = rand();
		return (x: number, y: number) => {
			const x0 = Math.floor(x);
			const y0 = Math.floor(y);
			const fx = x - x0;
			const fy = y - y0;
			const sx = fx * fx * (3 - 2 * fx);
			const sy = fy * fy * (3 - 2 * fy);
			const at = (ix: number, iy: number) =>
				values[(((iy % period) + period) % period) * period + (((ix % period) + period) % period)];
			const a = at(x0, y0);
			const b = at(x0 + 1, y0);
			const c = at(x0, y0 + 1);
			const d = at(x0 + 1, y0 + 1);
			return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
		};
	};

	const fractal = (basePeriod: number) => {
		const octaves = [0, 1, 2, 3].map((o) => lattice(basePeriod * 2 ** o));
		return (u: number, v: number) => {
			let sum = 0;
			let amp = 0.5;
			let norm = 0;
			for (let o = 0; o < octaves.length; o++) {
				const p = basePeriod * 2 ** o;
				sum += octaves[o](u * p, v * p) * amp;
				norm += amp;
				amp *= 0.5;
			}
			return sum / norm;
		};
	};

	const cells = (count: number) => {
		const px = new Float32Array(count * count);
		const py = new Float32Array(count * count);
		for (let i = 0; i < px.length; i++) {
			px[i] = rand();
			py[i] = rand();
		}
		return (u: number, v: number) => {
			const x = u * count;
			const y = v * count;
			const cx = Math.floor(x);
			const cy = Math.floor(y);
			let best = 9;
			for (let j = -1; j <= 1; j++) {
				for (let i = -1; i <= 1; i++) {
					const ix = (((cx + i) % count) + count) % count;
					const iy = (((cy + j) % count) + count) % count;
					const dx = cx + i + px[iy * count + ix] - x;
					const dy = cy + j + py[iy * count + ix] - y;
					best = Math.min(best, dx * dx + dy * dy);
				}
			}
			return Math.min(1, Math.sqrt(best));
		};
	};

	const r = fractal(4);
	const g = cells(10);
	const b = fractal(6);
	const a = cells(7);

	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const u = x / size;
			const v = y / size;
			const i = (y * size + x) * 4;
			data[i] = Math.round(r(u, v) * 255);
			data[i + 1] = Math.round(g(u, v) * 255);
			data[i + 2] = Math.round(b(u, v) * 255);
			data[i + 3] = Math.round(a(u, v) * 255);
		}
	}

	const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = 4;
	tex.colorSpace = NoColorSpace;
	tex.needsUpdate = true;
	return tex;
};
