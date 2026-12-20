import {
	attribute,
	cameraPosition,
	Fn,
	float,
	hash,
	If,
	instancedArray,
	instanceIndex,
	mix,
	select,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4,
} from "three/tsl";
import {
	BufferAttribute,
	BufferGeometry,
	DoubleSide,
	Mesh,
	MeshBasicNodeMaterial,
	NormalBlending,
	type Scene,
	Vector2,
	type WebGPURenderer,
} from "three/webgpu";
import type { Atmosphere } from "./sky";
import type { FloatNode } from "./types";
import { HULL_STEM, HULL_TRANSOM } from "./wake-sim";

/*
 * Water thrown by the hull: the thin sheets that peel off its sides where
 * the bottom meets the lake, and a low boil behind the transom.
 *
 * Every drop is simulated on the GPU. It is thrown from the hull once, at
 * the place the hull was at that instant and with the push the hull gave
 * it, and from then on it belongs to the lake, not the boat: it flies,
 * slows in the air, falls and is gone when it meets the water. So in a
 * turn the spray is left behind along the curve the boat has travelled,
 * each part of it still going the way it was thrown. Most of the water a
 * hull throws goes out sideways and low, not up: what is seen from astern
 * is a pair of short sheets beside the boat and a haze over the wake.
 */

export interface SprayState {
	x: number;
	z: number;
	heading: number;
	/** Speed through the water, m/s. */
	speed: number;
	/** How far forward of amidships the bottom is wet (where the sheets start). */
	wet: number;
	/** 0..1 and a little over: how hard the hull is throwing water. */
	strength: number;
	/** Height of the water beside the bow and behind the transom, metres. */
	bowLevel: number;
	sternLevel: number;
}

export interface Spray {
	/** Where the hull is and how hard it is throwing water. */
	update: (state: SprayState) => void;
	/** Move every drop on by `dt` seconds. */
	step: (renderer: WebGPURenderer, dt: number) => void;
	dispose: () => void;
}

export const createSpray = (scene: Scene, atmosphere: Atmosphere, count: number): Spray => {
	// Where each drop is and its age; how it is moving and how long it lasts.
	const places = instancedArray(count, "vec4");
	const motions = instancedArray(count, "vec4");
	const start = places.value.array as Float32Array;
	for (let i = 0; i < count; i++) start.set([0, -50, 0, 1e3], i * 4);

	const hullPos = uniform(new Vector2(0, 0));
	const hullWas = uniform(new Vector2(0, 0));
	const hullForward = uniform(new Vector2(0, -1));
	const forwardWas = uniform(new Vector2(0, -1));
	const speedU = uniform(0);
	const wetU = uniform(HULL_STEM);
	const strengthU = uniform(0);
	const bowLevel = uniform(0);
	const sternLevel = uniform(0);
	const dtU = uniform(1 / 60);
	const frameU = uniform(0);

	const advance = Fn(() => {
		const place = places.element(instanceIndex);
		const motion = motions.element(instanceIndex);
		const id = float(instanceIndex);
		const age = place.w.add(dtU);
		const level = mix(sternLevel, bowLevel, 0.5);
		// Air slows a drop as it falls.
		const velocity = motion.xyz.mul(dtU.mul(0.8).negate().exp()).sub(vec3(0, dtU.mul(9.8), 0));
		const moved = place.xyz.add(velocity.mul(dtU));
		const spent = age.greaterThanEqual(motion.w).or(moved.y.lessThan(level.sub(0.06)));
		If(spent, () => {
			const n = id.mul(1.618).add(frameU.mul(0.7548));
			const r1 = hash(n);
			const r2 = hash(n.add(17.31));
			const r3 = hash(n.add(41.77));
			const r4 = hash(n.add(73.13));
			const r5 = hash(n.add(97.9));
			const k = strengthU.min(1.3);
			// The harder the hull drives, the more of the drops are in the air.
			const thrown = r5.lessThan(dtU.mul(k).mul(5));
			If(thrown, () => {
				// The hull as it was at some moment within this frame, so that
				// a fast boat lays an even sheet and not a puff a frame.
				const at = mix(hullWas, hullPos, r4);
				const forward = mix(forwardWas, hullForward, r4).normalize();
				const right = vec2(forward.y.negate(), forward.x);
				const astern = hash(id.mul(3.17).add(1.3)).greaterThan(0.84);
				const port = hash(id.mul(5.9).add(0.4)).greaterThan(0.5).select(1, -1);
				// Off the sides: most from the forward edge of the wet bottom.
				const wetEdge = wetU.sub(0.25);
				const sideAlong = wetEdge.sub(r1.mul(r1).mul(wetEdge.sub(HULL_TRANSOM)));
				const beam = float(1)
					.sub(sideAlong.add(0.6).div(4.3).clamp(0, 1).pow(1.25))
					.mul(1.165)
					.add(0.03);
				const along = select(astern, float(HULL_TRANSOM - 0.2).sub(r1.mul(0.9)), sideAlong);
				const across = select(astern, r2.sub(0.5).mul(1.3), port.mul(beam));
				// Out and a little up: a flat sheet, flatter and wider at speed.
				const out = select(
					astern,
					r2.sub(0.5).mul(1.2),
					port.mul(r2.mul(2.4).add(1.3)).mul(k.mul(0.6).add(0.4))
				);
				const up = select(astern, r3.mul(0.9).add(0.3), r3.mul(r3).mul(1.9).add(0.45)).mul(
					k.mul(0.5).add(0.5)
				);
				// The water was still until the hull struck it: it takes on
				// only part of the boat's speed, and the boat leaves it behind.
				const carry = select(astern, float(0.12), r3.mul(0.2).add(0.22));
				const born = at.add(forward.mul(along)).add(right.mul(across));
				const height = mix(
					sternLevel,
					bowLevel,
					along
						.sub(HULL_TRANSOM)
						.div(HULL_STEM - HULL_TRANSOM)
						.clamp(0, 1)
				);
				const flat = forward.mul(speedU.mul(carry)).add(right.mul(out));
				const push = vec3(flat.x, up, flat.y);
				// Already part of a frame into its flight.
				const flown = dtU.mul(float(1).sub(r4));
				place.assign(vec4(vec3(born.x, height.add(0.03), born.y).add(push.mul(flown)), flown));
				motion.assign(vec4(push, r1.mul(0.5).add(0.45)));
			}).Else(() => {
				place.assign(vec4(0, -50, 0, 1e3));
			});
		}).Else(() => {
			place.assign(vec4(moved, age));
			motion.assign(vec4(velocity, motion.w));
		});
	})().compute(count);

	// One quad a drop, placed by the vertex shader from the drop's state.
	const ids = new Float32Array(count * 4);
	const corners = new Float32Array(count * 4 * 2);
	const index = new Uint32Array(count * 6);
	for (let i = 0; i < count; i++) {
		for (let c = 0; c < 4; c++) {
			ids[i * 4 + c] = i;
			corners.set([c & 1 ? 1 : -1, c & 2 ? 1 : -1], (i * 4 + c) * 2);
		}
		index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
	}
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(new Float32Array(count * 4 * 3), 3));
	geometry.setAttribute("drop", new BufferAttribute(ids, 1));
	geometry.setAttribute("corner", new BufferAttribute(corners, 2));
	geometry.setIndex(new BufferAttribute(index, 1));

	const drop = attribute("drop", "float");
	const corner = attribute("corner", "vec2");
	const place = places.element(drop.toUint());
	const motion = motions.element(drop.toUint());
	const age = place.w;
	const life = motion.w;
	const size = hash(drop.mul(2.39).add(9.1));

	// A drop is a short streak along its flight, turned side-on to the lens.
	const toCamera = cameraPosition.sub(place.xyz);
	const heading = motion.xyz.add(vec3(0, 0.001, 0)).normalize();
	const side = heading.cross(toCamera).normalize();
	const width = float(0.014).add(size.mul(0.022)).add(age.mul(0.05)) as FloatNode;
	const length = width.add(motion.xyz.length().mul(0.018));

	const material = new MeshBasicNodeMaterial();
	material.transparent = true;
	material.depthWrite = false;
	material.blending = NormalBlending;
	material.side = DoubleSide;
	material.fog = true;
	material.positionNode = place.xyz
		.add(side.mul(corner.x).mul(width))
		.add(heading.mul(corner.y).mul(length));
	material.colorNode = vec3(0.93, 0.97, 0.96).mul(
		atmosphere.sunRadiance.mul(0.085).add(atmosphere.ambient.mul(0.6))
	);
	const soft = smoothstep(1.0, 0.15, corner.length());
	material.opacityNode = soft
		.mul(smoothstep(0.0, 0.04, age))
		.mul(smoothstep(life, life.mul(0.4), age))
		.mul(0.34);

	const mesh = new Mesh(geometry, material);
	mesh.name = "spray";
	mesh.frustumCulled = false;
	mesh.renderOrder = 10.7;
	mesh.visible = false;
	mesh.userData.mainViewOnly = true;
	scene.add(mesh);

	let placed = false;
	// Drops still in the air after the hull stops throwing: keep going until they land.
	let airborne = 0;
	return {
		update: (s) => {
			const fx = -Math.sin(s.heading);
			const fz = -Math.cos(s.heading);
			if (placed) {
				hullWas.value.copy(hullPos.value);
				forwardWas.value.copy(hullForward.value);
			} else {
				hullWas.value.set(s.x, s.z);
				forwardWas.value.set(fx, fz);
				placed = true;
			}
			hullPos.value.set(s.x, s.z);
			hullForward.value.set(fx, fz);
			// Moved by a jump (back to the mooring), not by sailing: throw nothing along the gap.
			if (hullWas.value.distanceTo(hullPos.value) > 3) hullWas.value.copy(hullPos.value);
			speedU.value = s.speed;
			wetU.value = s.wet;
			strengthU.value = s.strength > 0.02 ? s.strength : 0;
			bowLevel.value = s.bowLevel;
			sternLevel.value = s.sternLevel;
		},
		step: (renderer, dt) => {
			if (strengthU.value > 0) airborne = 3;
			else airborne = Math.max(0, airborne - dt);
			mesh.visible = airborne > 0;
			if (!mesh.visible) return;
			dtU.value = Math.min(dt, 1 / 20);
			frameU.value = (frameU.value + 1) % 4096;
			renderer.compute(advance);
		},
		dispose: () => {
			scene.remove(mesh);
			geometry.dispose();
			material.dispose();
			advance.dispose();
		},
	};
};
