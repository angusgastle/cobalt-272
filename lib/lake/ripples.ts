import {
	Fn,
	float,
	If,
	instancedArray,
	instanceIndex,
	int,
	ivec2,
	select,
	texture,
	textureStore,
	uint,
	uniform,
	uvec2,
	vec2,
	vec4,
} from "three/tsl";
import { HalfFloatType, LinearFilter, StorageTexture, type WebGPURenderer } from "three/webgpu";

import type { Vec2Node } from "./types";

export interface Ripples {
	/** Water-surface slope (dh/dx, dh/dz) from the ripple field at a world xz position. */
	slopeAt: (xz: Vec2Node) => Vec2Node;
	/** Move the sliding ripple window to track the active focus (camera or boat). */
	setCenter: (x: number, z: number) => void;
	/** True when world (x, z) falls inside the active sliding ripple window. */
	contains: (x: number, z: number) => boolean;
	/** A single nudge at a world position, for trails under the pointer or hull wakes. */
	stamp: (x: number, z: number, strength: number, radius?: number) => void;
	/** A short oscillating source, like a dropped pebble: sends out a train of rings. */
	drop: (x: number, z: number, strength: number, radius?: number) => void;
	update: (renderer: WebGPURenderer, dt: number) => void;
	dispose: () => void;
}

/**
 * A sliding-window wave-equation height field run in a compute shader.
 *
 * The grid follows the active focus (bank or boat) in whole-cell steps so
 * existing wave energy shifts cleanly across the buffer without swimming,
 * and sleeps automatically once wave energy has dissipated so idle frames
 * pay zero compute cost.
 */
export const createRipples = (
	initialX: number,
	initialZ: number,
	size: number,
	n: number
): Ripples => {
	const count = n * n;
	const cell = size / n;
	const bufferA = instancedArray(new Float32Array(count), "float");
	const bufferB = instancedArray(new Float32Array(count), "float");

	const gradientTexture = new StorageTexture(n, n);
	gradientTexture.type = HalfFloatType;
	gradientTexture.magFilter = LinearFilter;
	gradientTexture.minFilter = LinearFilter;
	gradientTexture.generateMipmaps = false;

	let centerX = Math.round(initialX / cell) * cell;
	let centerZ = Math.round(initialZ / cell) * cell;
	const originUniform = uniform(vec2(centerX - size / 2, centerZ - size / 2));
	const shiftUniform = uniform(ivec2(0, 0));

	// Several stamps land in each step, so a hull stamping four points at
	// once is never queued behind itself (which delayed and dropped them).
	const STAMP_SLOTS = 4;
	const stampSlots = Array.from({ length: STAMP_SLOTS }, () => ({
		cell: uniform(vec2(-100, -100)),
		strength: uniform(0),
		radius: uniform(2),
	}));
	const dropCell = uniform(vec2(-100, -100));
	const dropStrength = uniform(0);
	const dropRadius = uniform(2);

	// (speed * dt / cell)^2 at 60 steps a second.
	const speed = 1.65;
	const k = Math.min(0.45, (speed / 60 / cell) ** 2);
	const dropHz = Math.min(2.2, speed / (4.6 * cell));
	const dropSeconds = 2 / dropHz;

	/** 0: read A as current and write B. 1: the other way round. */
	const phase = uniform(0);

	// Shift pass: when the window scrolls by (dx, dz) cells, copy shifted
	// heights from both buffers into scratch arrays, or shift in two steps:
	// even simpler, integrate the shift directly into the wave step!
	// Wait: in the wave equation, `previous` is written in-place at `instanceIndex`,
	// so reading `previous` at a shifted index in the same dispatch would race
	// across workgroups! Doing a tiny buffer-shift compute pass ONLY on frames
	// where the window actually steps by >= 4 cells (~3-4 times/sec while driving,
	// 0 times/sec while moored) is 100% race-free!
	const scratchA = instancedArray(new Float32Array(count), "float");
	const scratchB = instancedArray(new Float32Array(count), "float");

	const shiftToScratch = Fn(() => {
		const x = instanceIndex.mod(uint(n)).toInt();
		const y = instanceIndex.div(uint(n)).toInt();
		const sx = x.add(shiftUniform.x);
		const sy = y.add(shiftUniform.y);
		const valid = sx
			.greaterThanEqual(int(0))
			.and(sx.lessThan(int(n)))
			.and(sy.greaterThanEqual(int(0)))
			.and(sy.lessThan(int(n)));
		const safeX = select(valid, sx, int(0));
		const safeY = select(valid, sy, int(0));
		const srcIdx = safeY.mul(int(n)).add(safeX).toUint();
		scratchA.element(instanceIndex).assign(select(valid, bufferA.element(srcIdx), float(0)));
		scratchB.element(instanceIndex).assign(select(valid, bufferB.element(srcIdx), float(0)));
	})().compute(count);

	const copyFromScratch = Fn(() => {
		bufferA.element(instanceIndex).assign(scratchA.element(instanceIndex));
		bufferB.element(instanceIndex).assign(scratchB.element(instanceIndex));
	})().compute(count);

	const step = Fn(() => {
		const size1 = uint(n - 1);
		const x = instanceIndex.mod(uint(n));
		const y = instanceIndex.div(uint(n));
		const xl = select(x.equal(uint(0)), x, x.sub(uint(1)));
		const xr = select(x.equal(size1), x, x.add(uint(1)));
		const yd = select(y.equal(uint(0)), y, y.sub(uint(1)));
		const yu = select(y.equal(size1), y, y.add(uint(1)));
		const left = y.mul(uint(n)).add(xl);
		const right = y.mul(uint(n)).add(xr);
		const down = yd.mul(uint(n)).add(x);
		const up = yu.mul(uint(n)).add(x);

		const cellPosition = vec2(x.toFloat(), y.toFloat());
		const dd = cellPosition.sub(dropCell).length().div(dropRadius);
		let stamp = dropStrength.mul(dd.mul(dd).negate().exp());
		for (const slot of stampSlots) {
			const d = cellPosition.sub(slot.cell).length().div(slot.radius);
			stamp = stamp.add(slot.strength.mul(d.mul(d).negate().exp()));
		}

		// Absorb at the border so rings do not bounce back.
		const edge = float(1)
			.sub(
				cellPosition
					.div(float(n - 1))
					.sub(0.5)
					.abs()
					.mul(2)
					.pow(8)
			)
			.min(1);
		const fade = edge.x.min(edge.y);

		const advance = (current: typeof bufferA, previous: typeof bufferA) => {
			const h = current.element(instanceIndex);
			const sum = current
				.element(left)
				.add(current.element(right))
				.add(current.element(down))
				.add(current.element(up));
			const next = h
				.mul(2)
				.sub(previous.element(instanceIndex))
				.add(sum.sub(h.mul(4)).mul(k))
				// Damping: an old wake settles in about a second and a half,
				// instead of lingering as long curved bands across the water.
				.mul(0.991)
				.add(stamp)
				.mul(fade)
				.toVar();
			previous.element(instanceIndex).assign(next);
			const gradX = current
				.element(right)
				.sub(current.element(left))
				.div(2 * cell);
			const gradZ = current
				.element(up)
				.sub(current.element(down))
				.div(2 * cell);
			textureStore(gradientTexture, uvec2(x, y), vec4(gradX, gradZ, next, 1));
		};

		If(phase.lessThan(0.5), () => {
			advance(bufferA, bufferB);
		}).Else(() => {
			advance(bufferB, bufferA);
		});
	})().compute(count);

	const slopeAt = (xz: Vec2Node): Vec2Node => {
		const uv = xz.sub(originUniform).div(size);
		// Smooth border fade so ripples never clip harshly at the window boundary.
		const borderX = uv.x.min(uv.x.oneMinus()).mul(14).clamp(0, 1);
		const borderY = uv.y.min(uv.y.oneMinus()).mul(14).clamp(0, 1);
		const weight = borderX.mul(borderY);
		const inside = weight.greaterThan(0.001);
		return select(inside, texture(gradientTexture, uv).rg.mul(weight), vec2(0, 0)) as Vec2Node;
	};

	const toCell = (world: number, centre: number) => (world - (centre - size / 2)) / cell;
	const stamps: Array<[number, number, number, number]> = [];
	const drops: Array<[number, number, number, number]> = [];
	let activeDrop: {
		strength: number;
		age: number;
		worldX: number;
		worldZ: number;
		radius: number;
	} | null = null;
	let pendingTargetX = centerX;
	let pendingTargetZ = centerZ;
	// Remain active for ~6.5 seconds after any disturbance so waves settle cleanly to zero,
	// then pause compute dispatches completely until the next ripple event.
	let awakeFor = 0.2;
	let flip = false;

	const contains = (x: number, z: number) =>
		Math.abs(x - centerX) < size / 2 - 1.2 && Math.abs(z - centerZ) < size / 2 - 1.2;

	return {
		slopeAt,
		setCenter: (x, z) => {
			pendingTargetX = x;
			pendingTargetZ = z;
		},
		contains,
		stamp: (x, z, strength, radius = 0.45) => {
			if (!contains(x, z)) return;
			if (stamps.length < 64) stamps.push([x, z, strength, radius]);
			awakeFor = 6.5;
		},
		drop: (x, z, strength, radius = 0.4) => {
			if (!contains(x, z)) return;
			if (drops.length < 6) drops.push([x, z, strength, radius]);
			awakeFor = 7.5;
		},
		update: (renderer, dt) => {
			// Scroll window in steps of >= 4 cells (~0.6-1.0 m) when tracking a moving boat.
			const dxCells = Math.round((pendingTargetX - centerX) / cell);
			const dzCells = Math.round((pendingTargetZ - centerZ) / cell);
			if (Math.abs(dxCells) >= 4 || Math.abs(dzCells) >= 4) {
				centerX += dxCells * cell;
				centerZ += dzCells * cell;
				originUniform.value.set(centerX - size / 2, centerZ - size / 2);
				if (awakeFor > 0) {
					shiftUniform.value.set(dxCells, dzCells);
					renderer.compute(shiftToScratch);
					renderer.compute(copyFromScratch);
				}
			}

			if (awakeFor <= 0 && stamps.length === 0 && drops.length === 0 && !activeDrop) {
				return;
			}
			awakeFor = Math.max(0, awakeFor - dt);

			for (const slot of stampSlots) {
				const next = stamps.shift();
				if (next) {
					slot.cell.value.set(toCell(next[0], centerX), toCell(next[1], centerZ));
					slot.strength.value = next[2];
					slot.radius.value = next[3] / cell;
				} else {
					slot.strength.value = 0;
				}
			}

			if (!activeDrop) {
				const started = drops.shift();
				if (started) {
					activeDrop = {
						strength: started[2],
						age: 0,
						worldX: started[0],
						worldZ: started[1],
						radius: started[3],
					};
				}
			}
			if (activeDrop) {
				activeDrop.age += dt;
				dropCell.value.set(toCell(activeDrop.worldX, centerX), toCell(activeDrop.worldZ, centerZ));
				dropRadius.value = activeDrop.radius / cell;
				const t = activeDrop.age / dropSeconds;
				dropStrength.value =
					t < 1
						? activeDrop.strength *
							Math.sin(Math.PI * t) *
							Math.cos(activeDrop.age * dropHz * Math.PI * 2)
						: 0;
				if (t >= 1) activeDrop = null;
			} else {
				dropStrength.value = 0;
			}

			phase.value = flip ? 1 : 0;
			renderer.compute(step);
			flip = !flip;
		},
		dispose: () => {
			shiftToScratch.dispose();
			copyFromScratch.dispose();
			step.dispose();
			gradientTexture.dispose();
		},
	};
};
