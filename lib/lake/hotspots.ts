import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
	atan,
	attribute,
	exp,
	float,
	hash,
	instanceIndex,
	mix,
	positionGeometry,
	positionLocal,
	sin,
	smoothstep,
	uniform,
	vec2,
	vec3,
} from "three/tsl";
import {
	ConeGeometry,
	CylinderGeometry,
	DoubleSide,
	Euler,
	Group,
	InstancedMesh,
	LatheGeometry,
	Matrix4,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	Quaternion,
	RingGeometry,
	type Scene,
	SphereGeometry,
	TorusGeometry,
	Vector2,
	Vector3,
} from "three/webgpu";
import type { WaterSurface } from "./boat";
import { mulberry32 } from "./noise";
import type { Ripples } from "./ripples";
import { shoreDistance, terrainHeight } from "./terrain";
import type { FloatNode, FloatUniform, Vec2Node } from "./types";
import { createBirdGeometry } from "./wildlife";

/** A place on the water to park the boat. */
export interface HotspotSpot {
	id: string;
	x: number;
	z: number;
}

/** What the boat is, as far as the markers care: where it is and which way it points. */
export interface HotspotBoat {
	position: Vector3;
	readonly heading: number;
}

export interface Hotspots {
	/** The spots as placed: any that fell too near a bank were moved out. */
	readonly spots: readonly HotspotSpot[];
	/**
	 * Water-surface slope (dh/dx, dh/dz) of every hotspot's ring bursts at a
	 * world xz position, for the water to add to its own waves.
	 */
	slopeAt: (xz: Vec2Node) => Vec2Node;
	/** Collected spots keep their marker, but it quietens down. */
	setCollected: (ids: readonly string[]) => void;
	update: (dt: number, time: number, surface: WaterSurface, boat: HotspotBoat) => void;
	dispose: () => void;
}

/** Park within this many metres of the centre to trigger a hotspot. */
export const HOTSPOT_RADIUS = 7;

/** Deep-water middle of the lake: spots too near a bank are walked toward it. */
const LAKE_CENTRE = { x: 10, z: -195 };

/**
 * Each hotspot is marked by something that really lives on a lake, in this
 * order: one mooring buoy, rising fish, a loon, gulls, and a deadhead (a
 * sunken log standing on end with its tip just out of the water).
 */
type Kind = "buoy" | "fish" | "loon" | "gulls" | "deadhead";
const KINDS: Kind[] = ["buoy", "fish", "loon", "gulls", "deadhead"];

/**
 * Ring bursts: whatever disturbs the water sends out one train of rings.
 * Three wavelengths travel at their own deep-water speeds, so a burst
 * spreads into a widening packet with the long waves leading; it weakens
 * with distance and age, and is broken into arcs rather than full circles.
 */
const BURST_WAVES = [
	{ length: 0.9, steep: 0.85 },
	{ length: 1.6, steep: 0.7 },
	{ length: 2.6, steep: 0.45 },
].map((w) => {
	const k = (Math.PI * 2) / w.length;
	const c = Math.sqrt(9.81 / k);
	return { ...w, k, c, group: c / 2 };
});
/** How many bursts can be spreading at once, across all the hotspots. */
const BURST_SLOTS = 3;
/** The whole burst drifts a little downwind as it spreads. */
const BURST_DRIFT = vec2(0.07, 0.045);

/** The wind's heading, matching the water's travelling waves. */
const WIND_ANGLE = 0.62;

interface Floater {
	anchorX: number;
	anchorZ: number;
	ox: number;
	oz: number;
	vx: number;
	vz: number;
	heave: number;
	heaveV: number;
	lastWater: number;
	sinceStamp: number;
	/** Pull back toward the anchor, per second squared per metre. */
	tether: number;
	omega: number;
	zeta: number;
	/** Half-width the boat must keep from it. */
	clearance: number;
	lean: number;
	object: Group;
	chain?: Mesh;
}

export const createHotspots = (
	scene: Scene,
	wanted: readonly HotspotSpot[],
	ripples: Ripples,
	timeNode: FloatUniform
): Hotspots => {
	const disposables: Array<{ dispose: () => void }> = [];
	const objects: Array<Group | Mesh | InstancedMesh> = [];
	const add = <T extends Group | Mesh | InstancedMesh>(object: T) => {
		scene.add(object);
		objects.push(object);
		return object;
	};

	const marks = wanted.map((spot, index) => {
		let { x, z } = spot;
		for (let i = 0; i < 60 && shoreDistance(x, z) > -(HOTSPOT_RADIUS + 5); i++) {
			const dx = LAKE_CENTRE.x - x;
			const dz = LAKE_CENTRE.z - z;
			const length = Math.hypot(dx, dz) || 1;
			x += (dx / length) * 4;
			z += (dz / length) * 4;
		}
		return {
			spot: { id: spot.id, x, z },
			kind: KINDS[index % KINDS.length],
			rand: mulberry32(1000 + index * 77),
			/** When this mark last sent out rings. */
			lastBurst: -1000,
			seed: index * 1.93,
			collected: false,
		};
	});

	// A few shared slots, reused oldest first: bursts are sporadic, so this is
	// plenty, and it keeps the per-pixel cost of the water fixed however many
	// hotspots there are.
	const slots = Array.from({ length: BURST_SLOTS }, () => ({
		centre: uniform(new Vector2(0, 0)),
		start: uniform(-1000),
		amp: uniform(0),
		seed: uniform(0),
	}));

	const slopeAt = (xz: Vec2Node): Vec2Node => {
		let total: Vec2Node = vec2(0, 0) as Vec2Node;
		for (const slot of slots) {
			const age = timeNode.sub(slot.start).max(0);
			const offset = xz.sub(slot.centre.add(BURST_DRIFT.mul(age)));
			const r = offset.length();
			const theta = atan(offset.y, offset.x);
			const arcs = smoothstep(
				0.2,
				0.65,
				sin(theta.mul(3).add(slot.seed).add(age.mul(0.15)))
					.mul(0.3)
					.add(sin(theta.mul(7).sub(slot.seed.mul(1.3))).mul(0.2))
					.add(0.55)
			);
			const life = smoothstep(0, 0.2, age)
				.mul(exp(age.mul(-1 / 3.6)))
				.mul(slot.amp);
			let packet: FloatNode = float(0);
			for (const w of BURST_WAVES) {
				const front = r.sub(age.mul(w.group)).div(age.mul(0.3).add(0.45));
				packet = packet.add(
					r
						.sub(age.mul(w.c))
						.mul(w.k)
						.cos()
						.mul(exp(front.mul(front).negate()))
						.mul(w.steep)
				);
			}
			const fall = r
				.add(0.5)
				.sqrt()
				.reciprocal()
				.mul(smoothstep(0.1, 0.6, r));
			total = total.add(
				offset.div(r.max(0.001)).mul(packet.mul(life).mul(arcs).mul(fall))
			) as Vec2Node;
		}
		return total;
	};

	/** Start a burst of rings, and stir the wave simulation there for close-up. */
	const burst = (
		mark: (typeof marks)[number],
		x: number,
		z: number,
		amount: number,
		time: number
	) => {
		const quiet = mark.collected ? 0.45 : 1;
		let slot = slots[0];
		for (const s of slots) if (s.start.value < slot.start.value) slot = s;
		slot.centre.value.set(x, z);
		slot.start.value = time;
		slot.amp.value = amount * quiet;
		slot.seed.value = mark.rand() * 6.283;
		mark.lastBurst = time;
		if (ripples.contains(x, z)) ripples.drop(x, z, 0.03 * amount * quiet, 0.35);
	};

	// ── Splashes: a crown of droplets and a fading patch of foam ──
	const SPLASHES = 4;
	const DROPS = 14;
	const dropMaterial = new MeshStandardNodeMaterial();
	dropMaterial.color.setRGB(0.9, 0.95, 0.95);
	dropMaterial.roughness = 0.15;
	const dropMesh = add(
		new InstancedMesh(new SphereGeometry(1, 6, 4), dropMaterial, SPLASHES * DROPS)
	);
	dropMesh.frustumCulled = false;
	disposables.push(dropMesh.geometry, dropMaterial);
	const foamGeometry = new RingGeometry(0.15, 1, 24, 1);
	foamGeometry.rotateX(-Math.PI / 2);
	disposables.push(foamGeometry);
	const splashes = Array.from({ length: SPLASHES }, () => {
		const fade = uniform(0);
		const material = new MeshBasicNodeMaterial();
		material.transparent = true;
		material.depthWrite = false;
		material.side = DoubleSide;
		material.color.setRGB(0.88, 0.94, 0.93);
		// A soft, broken ring of foam where the splash came down.
		const rr = positionGeometry.xz.length();
		const around = atan(positionGeometry.z, positionGeometry.x);
		const broken = sin(around.mul(5).add(rr.mul(6)))
			.mul(sin(around.mul(3).sub(1.3)))
			.mul(0.5)
			.add(0.5);
		material.opacityNode = fade
			.mul(smoothstep(0.15, 0.55, rr).mul(smoothstep(1, 0.6, rr)))
			.mul(broken)
			.mul(0.5);
		const foam = add(new Mesh(foamGeometry, material));
		foam.renderOrder = 11;
		foam.visible = false;
		disposables.push(material);
		return {
			fade,
			foam,
			age: 99,
			x: 0,
			z: 0,
			size: 1,
			drops: Array.from({ length: DROPS }, () => ({ vx: 0, vy: 0, vz: 0 })),
		};
	});
	let nextSplash = 0;
	const splash = (x: number, z: number, size: number, rand: () => number) => {
		const s = splashes[nextSplash];
		nextSplash = (nextSplash + 1) % SPLASHES;
		// Start a frame early: the droplets and foam move to the new spot while
		// still invisible, so motion blur never sees them jump there from the
		// last splash (which drew a dotted streak across the lake).
		s.age = -0.05;
		s.x = x;
		s.z = z;
		s.size = size;
		for (const d of s.drops) {
			const a = rand() * Math.PI * 2;
			const out = (0.4 + rand() * 0.9) * size;
			d.vx = Math.cos(a) * out;
			d.vz = Math.sin(a) * out;
			d.vy = (1.2 + rand() * 1.6) * Math.sqrt(size);
		}
	};
	const matrix = new Matrix4();
	const quaternion = new Quaternion();
	const euler = new Euler();
	const position = new Vector3();
	const scale = new Vector3();
	const updateSplashes = (dt: number, surface: WaterSurface, time: number) => {
		splashes.forEach((s, i) => {
			s.age += dt;
			const alive = s.age >= 0 && s.age < 0.9;
			s.drops.forEach((d, j) => {
				const t = Math.max(0, Math.min(0.9, s.age));
				const y = d.vy * t - 4.9 * t * t;
				const up = alive && y > -0.05;
				// Spent droplets wait, invisible, where they fell.
				position.set(s.x + d.vx * t, up ? y : -0.3, s.z + d.vz * t);
				const r = 0.018 * s.size * (1 - t * 0.6);
				scale.setScalar(up ? r : 0);
				matrix.compose(position, quaternion.identity(), scale);
				dropMesh.setMatrixAt(i * DROPS + j, matrix);
			});
			const foamLife = 3.2;
			// Drawn (at zero opacity) through its lead-in frame, so its
			// previous position is already here when it appears.
			s.foam.visible = s.age < foamLife;
			if (s.foam.visible) {
				const age = Math.max(0, s.age);
				const grow = 0.35 + Math.min(1, age / 1.2) * 0.9;
				s.foam.position.set(s.x, surface.heightAt(s.x, s.z, time) + 0.02, s.z);
				s.foam.scale.setScalar(grow * s.size);
				s.fade.value = s.age < 0 ? 0 : Math.min(1, age * 8) * (1 - age / foamLife) ** 1.5;
			}
		});
		dropMesh.instanceMatrix.needsUpdate = true;
	};

	// ── Shared floating behaviour: buoy and deadhead ──
	const floaters: Array<{ mark: (typeof marks)[number]; f: Floater }> = [];
	const updateFloater = (
		mark: (typeof marks)[number],
		f: Floater,
		dt: number,
		time: number,
		surface: WaterSurface,
		boat: HotspotBoat
	) => {
		const x = f.anchorX + f.ox;
		const z = f.anchorZ + f.oz;
		const h = surface.heightAt(x, z, time);
		const hx = surface.heightAt(x + 0.35, z, time);
		const hz = surface.heightAt(x, z + 0.35, time);
		const wind = surface.windAt(x, z, time);
		// Wind sets it a little downwind; its line (or the bed) pulls it back.
		const push = 0.05 * wind;
		f.vx += (Math.cos(WIND_ANGLE) * push - f.ox * f.tether - f.vx * 1.1) * dt;
		f.vz += (Math.sin(WIND_ANGLE) * push - f.oz * f.tether - f.vz * 1.1) * dt;
		// The boat shoves it aside rather than driving through it.
		const fx = -Math.sin(boat.heading);
		const fz = -Math.cos(boat.heading);
		const dx = x - boat.position.x;
		const dz = z - boat.position.z;
		const along = Math.max(-3.6, Math.min(3.6, dx * fx + dz * fz));
		const cx = dx - fx * along;
		const cz = dz - fz * along;
		const gap = Math.hypot(cx, cz) || 0.001;
		const reach = 1.25 + f.clearance;
		if (gap < reach) {
			const overlap = reach - gap;
			f.ox += (cx / gap) * overlap;
			f.oz += (cz / gap) * overlap;
			f.vx += (cx / gap) * overlap * 6;
			f.vz += (cz / gap) * overlap * 6;
			f.heaveV -= overlap * 2.5;
			if (time - mark.lastBurst > 1.2) burst(mark, x, z, 0.6, time);
		}
		f.ox += f.vx * dt;
		f.oz += f.vz * dt;
		// Heave: a light spring toward the water, so it lags each wave and bobs.
		const a = f.omega * f.omega * (h - f.heave) - 2 * f.zeta * f.omega * f.heaveV;
		f.heaveV += a * dt;
		f.heave += f.heaveV * dt;
		// Rings from its own bobbing, when it moves against the water.
		const waterV = dt > 0 ? (h - f.lastWater) / dt : 0;
		f.lastWater = h;
		f.sinceStamp += dt;
		const relative = Math.abs(f.heaveV - waterV);
		if (f.sinceStamp > 0.28 && relative > 0.04 && ripples.contains(x, z)) {
			f.sinceStamp = 0;
			ripples.stamp(x, z, Math.min(0.02, relative * 0.07), 0.45);
		}
		// It leans with the water's slope, and trails on its line when pushed.
		const slopeX = (hx - h) / 0.35;
		const slopeZ = (hz - h) / 0.35;
		f.object.position.set(x, f.heave, z);
		f.object.rotation.set(slopeZ * 0.8 + f.vz * 0.25 + f.lean, 0, -slopeX * 0.8 - f.vx * 0.25);
		if (f.chain) {
			const bed = terrainHeight(f.anchorX, f.anchorZ);
			const from = new Vector3(f.anchorX, bed, f.anchorZ);
			const to = new Vector3(x, f.heave - 0.3, z);
			const span = to.clone().sub(from);
			f.chain.position.copy(from).add(to).multiplyScalar(0.5);
			f.chain.scale.set(1, span.length(), 1);
			f.chain.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), span.normalize());
		}
	};

	// ── The mooring buoy ──
	const buoyMaterial = new MeshStandardNodeMaterial();
	buoyMaterial.roughness = 0.35;
	// Canadian mooring buoys are white with a blue band.
	buoyMaterial.colorNode = mix(
		vec3(0.82, 0.83, 0.82),
		vec3(0.03, 0.12, 0.42),
		smoothstep(0.02, 0.04, positionLocal.y).mul(smoothstep(0.2, 0.18, positionLocal.y))
	).mul(mix(vec3(1), vec3(0.45, 0.55, 0.35), smoothstep(-0.02, -0.12, positionLocal.y)));
	const metalMaterial = new MeshStandardNodeMaterial();
	metalMaterial.color.setRGB(0.25, 0.24, 0.22);
	metalMaterial.roughness = 0.6;
	metalMaterial.metalness = 0.8;
	disposables.push(buoyMaterial, metalMaterial);

	// ── The deadhead ──
	const barkMaterial = new MeshStandardNodeMaterial();
	barkMaterial.roughness = 0.9;
	const grain = hash(vec2(positionLocal.x.mul(30).floor(), positionLocal.y.mul(2).floor()));
	barkMaterial.colorNode = mix(vec3(0.11, 0.075, 0.045), vec3(0.2, 0.15, 0.1), grain.mul(0.6))
		// The cut end at the top is paler, sun-bleached wood.
		.mul(mix(vec3(1), vec3(2.2, 2.1, 1.9), smoothstep(1.55, 1.6, positionLocal.y)))
		// Slimy green where the water washes over it.
		.mul(mix(vec3(1), vec3(0.6, 0.85, 0.45), smoothstep(1.35, 0.9, positionLocal.y)));
	disposables.push(barkMaterial);

	// ── Fish, loon and gulls ──
	const fishMaterial = new MeshStandardNodeMaterial();
	fishMaterial.roughness = 0.35;
	fishMaterial.colorNode = mix(
		vec3(0.06, 0.08, 0.05),
		vec3(0.55, 0.5, 0.38),
		smoothstep(0.01, -0.04, positionLocal.y)
	);
	const loonMaterial = new MeshStandardNodeMaterial();
	loonMaterial.roughness = 0.5;
	// Black head and neck with a white necklace, chequered back, white belly.
	const fleck = smoothstep(
		0.55,
		0.8,
		sin(positionLocal.x.mul(90))
			.mul(sin(positionLocal.z.mul(70)))
			.abs()
	);
	loonMaterial.colorNode = mix(
		mix(
			vec3(0.02, 0.022, 0.025),
			vec3(0.75, 0.75, 0.72),
			fleck.mul(smoothstep(0.05, 0.1, positionLocal.y)).mul(smoothstep(0.1, -0.1, positionLocal.z))
		),
		vec3(0.8, 0.8, 0.78),
		smoothstep(0.0, -0.04, positionLocal.y)
	).add(
		vec3(0.6)
			.mul(smoothstep(0.012, 0.0, positionLocal.y.sub(0.2).abs()))
			.mul(smoothstep(0.17, 0.24, positionLocal.z))
	);
	disposables.push(fishMaterial, loonMaterial);

	const weight = attribute("weight", "float");
	const gullMaterial = new MeshStandardNodeMaterial();
	gullMaterial.roughness = 0.75;
	gullMaterial.side = DoubleSide;
	gullMaterial.colorNode = mix(
		mix(vec3(0.85, 0.86, 0.85), vec3(0.55, 0.58, 0.62), smoothstep(0.02, 0.2, weight)),
		vec3(0.05),
		smoothstep(0.82, 0.9, weight)
	);
	// Wing fold and flap strength ride in each instance's scale (narrower
	// when folded, flatter when not flapping): an extra per-instance
	// attribute here broke three's previous-frame matrices, smearing the
	// gulls across the sky under motion blur.
	const flap = timeNode.mul(8).add(hash(instanceIndex).mul(6.283)).sin();
	gullMaterial.positionNode = positionLocal.add(vec3(0, weight.mul(weight).mul(flap).mul(0.2), 0));
	disposables.push(gullMaterial);

	type Creature = {
		mark: (typeof marks)[number];
		update: (dt: number, time: number, surface: WaterSurface, boat: HotspotBoat) => void;
	};
	const creatures: Creature[] = [];
	const boatDistance = (boat: HotspotBoat, x: number, z: number) =>
		Math.hypot(boat.position.x - x, boat.position.z - z);

	for (const mark of marks) {
		const { x, z } = mark.spot;
		const rand = mark.rand;

		if (mark.kind === "buoy") {
			const ball = new LatheGeometry(
				Array.from({ length: 13 }, (_, i) => {
					const a = -Math.PI / 2 + (i / 12) * Math.PI;
					return new Vector2(Math.max(0.001, Math.cos(a) * 0.32), Math.sin(a) * 0.3 + 0.08);
				}),
				20
			);
			const eye = new TorusGeometry(0.06, 0.014, 6, 12);
			eye.translate(0, 0.43, 0);
			const stalk = new CylinderGeometry(0.02, 0.025, 0.08, 6);
			stalk.translate(0, 0.38, 0);
			const object = add(new Group());
			const body = new Mesh(ball, buoyMaterial);
			const fittings = new Mesh(mergeGeometries([eye, stalk]), metalMaterial);
			body.castShadow = true;
			object.add(body, fittings);
			const chainGeometry = new CylinderGeometry(0.012, 0.012, 1, 5);
			const chain = add(new Mesh(chainGeometry, metalMaterial));
			disposables.push(ball, eye, stalk, fittings.geometry, chainGeometry);
			const f: Floater = {
				anchorX: x,
				anchorZ: z,
				ox: 0,
				oz: 0,
				vx: 0,
				vz: 0,
				heave: 0,
				heaveV: 0,
				lastWater: 0,
				sinceStamp: 0,
				tether: 0.45,
				omega: 5.2,
				zeta: 0.12,
				clearance: 0.35,
				lean: 0,
				object,
				chain,
			};
			floaters.push({ mark, f });
		}

		if (mark.kind === "deadhead") {
			// A log about 3.2 m long, anchored by its root end in the bed,
			// leaning downwind with about 0.3 m of its tip clear of the water.
			const log = new CylinderGeometry(0.15, 0.19, 3.2, 10, 4);
			log.translate(0, 0.1, 0);
			const object = add(new Group());
			const mesh = new Mesh(log, barkMaterial);
			mesh.castShadow = true;
			mesh.position.y = -1.3;
			object.add(mesh);
			disposables.push(log);
			floaters.push({
				mark,
				f: {
					anchorX: x,
					anchorZ: z,
					ox: 0,
					oz: 0,
					vx: 0,
					vz: 0,
					heave: 0,
					heaveV: 0,
					lastWater: 0,
					sinceStamp: 0,
					tether: 2.2,
					omega: 2.6,
					zeta: 0.18,
					clearance: 0.25,
					lean: 0.28,
					object,
				},
			});
			// Now and then a bigger wave catches it and it dips and rolls.
			let nextNod = 3 + rand() * 8;
			creatures.push({
				mark,
				update: (dt, time) => {
					nextNod -= dt;
					if (nextNod > 0) return;
					nextNod = (mark.collected ? 14 : 6) + rand() * 10;
					const entry = floaters.find((e) => e.mark === mark);
					if (!entry) return;
					entry.f.heaveV -= 0.35 + rand() * 0.3;
					burst(mark, entry.f.anchorX + entry.f.ox, entry.f.anchorZ + entry.f.oz, 0.55, time);
				},
			});
		}

		if (mark.kind === "fish") {
			const body = new SphereGeometry(1, 10, 6);
			body.scale(0.05, 0.075, 0.26);
			const tail = new ConeGeometry(0.07, 0.12, 4);
			tail.rotateX(-Math.PI / 2);
			tail.scale(0.25, 1, 1);
			tail.translate(0, 0, -0.3);
			const geometry = mergeGeometries([body, tail]);
			const fish = add(new Mesh(geometry, fishMaterial));
			disposables.push(body, tail, geometry);
			// Between rises the fish cruises about a metre down toward the
			// next place it will rise (it never jumps there, which would also
			// smear under motion blur), and is there to see from below.
			const pickRise = () => {
				const a = rand() * Math.PI * 2;
				const d = 1.5 + rand() * 5;
				return [x + Math.cos(a) * d, z + Math.sin(a) * d];
			};
			let [fx, fz] = pickRise();
			let px = x;
			let pz = z;
			let wait = 2 + rand() * 5;
			let waited = 0;
			let t = -1;
			let leap = false;
			let heading = 0;
			creatures.push({
				mark,
				update: (dt, time, surface, boat) => {
					if (t < 0) {
						waited += dt;
						const k = Math.min(1, waited / wait);
						const cx = px + (fx - px) * k;
						const cz = pz + (fz - pz) * k;
						heading = Math.atan2(fx - px, fz - pz);
						// Climbs from a metre down in the last half-second.
						const climb = Math.max(0, 1 - (wait - waited) / 0.5);
						fish.position.set(cx, surface.heightAt(cx, cz, time) - 1.1 + climb * 0.95, cz);
						fish.rotation.set(-climb * 0.5, heading, Math.sin(time * 6) * 0.08, "YXZ");
						// Fish stay down while a boat is right on top of them.
						if (waited < wait || boatDistance(boat, fx, fz) < 5) return;
						t = 0;
						leap = rand() < 0.3;
						burst(mark, fx, fz, leap ? 0.9 : 0.6, time);
						splash(fx, fz, leap ? 0.8 : 0.45, rand);
					}
					t += dt;
					const span = leap ? 0.75 : 0.6;
					const k = Math.min(1, t / span);
					const reach = leap ? 1.2 : 0.4;
					const water = surface.heightAt(fx, fz, time);
					const ex = fx + Math.sin(heading) * reach * k;
					const ez = fz + Math.cos(heading) * reach * k;
					if (leap) {
						// A ballistic arc a little over a metre long, nose first.
						fish.position.set(ex, water - 0.1 + Math.sin(k * Math.PI) * 0.55, ez);
						fish.rotation.set(-Math.cos(k * Math.PI) * 0.9, heading, 0, "YXZ");
					} else {
						// A rise: the back rolls up through the surface and down again.
						fish.position.set(ex, water - 0.15 + Math.sin(k * Math.PI) * 0.15, ez);
						fish.rotation.set(-Math.cos(k * Math.PI) * 0.5, heading, 0, "YXZ");
					}
					if (t >= span) {
						t = -1;
						if (leap) {
							splash(ex, ez, 0.6, rand);
							burst(mark, ex, ez, 0.7, time);
						}
						px = ex;
						pz = ez;
						[fx, fz] = pickRise();
						waited = 0;
						// Sometimes a second rise follows close behind.
						wait = rand() < 0.35 ? 1.4 + rand() : (mark.collected ? 16 : 5) + rand() * 9;
					}
				},
			});
		}

		if (mark.kind === "loon") {
			const body = new SphereGeometry(1, 12, 8);
			body.scale(0.12, 0.085, 0.36);
			const neck = new CylinderGeometry(0.035, 0.05, 0.16, 8);
			neck.rotateX(0.35);
			neck.translate(0, 0.12, 0.26);
			const head = new SphereGeometry(0.06, 10, 8);
			head.scale(0.9, 0.9, 1.2);
			head.translate(0, 0.2, 0.31);
			const beak = new ConeGeometry(0.016, 0.11, 6);
			beak.rotateX(Math.PI / 2);
			beak.translate(0, 0.19, 0.42);
			const geometry = mergeGeometries([body, neck, head, beak].map((g) => g.toNonIndexed()));
			const loon = add(new Mesh(geometry, loonMaterial));
			loon.castShadow = true;
			disposables.push(body, neck, head, beak, geometry);
			let lx = x + 2;
			let lz = z;
			let heading = 0;
			let state: "float" | "diving" | "under" | "surfacing" = "float";
			let timer = 8 + rand() * 10;
			let tx = lx;
			let tz = lz;
			let depth = 0;
			creatures.push({
				mark,
				update: (dt, time, surface, boat) => {
					timer -= dt;
					const water = surface.heightAt(lx, lz, time);
					if (state === "float") {
						// Paddle slowly in loose circles round the spot.
						heading += Math.sin(time * 0.13 + mark.seed) * 0.25 * dt;
						const pull = Math.atan2(x - lx, z - lz);
						if (Math.hypot(lx - x, lz - z) > 6) {
							heading += Math.atan2(Math.sin(pull - heading), Math.cos(pull - heading)) * dt;
						}
						lx += Math.sin(heading) * 0.25 * dt;
						lz += Math.cos(heading) * 0.25 * dt;
						// Loons dive when a boat comes close.
						if (timer < 0 || boatDistance(boat, lx, lz) < 9) {
							state = "diving";
							timer = 0.7;
							burst(mark, lx, lz, 0.7, time);
							splash(lx, lz, 0.35, rand);
						}
						depth = 0;
					} else if (state === "diving") {
						depth = (1 - timer / 0.7) * 1.2;
						if (timer < 0) {
							state = "under";
							timer = 8 + rand() * 9;
							const a = rand() * Math.PI * 2;
							const d = 3 + rand() * 6;
							tx = x + Math.cos(a) * d;
							tz = z + Math.sin(a) * d;
						}
					} else if (state === "under") {
						// Swims away under water: visible from below.
						const a = Math.atan2(tx - lx, tz - lz);
						heading = a;
						const step = Math.min(Math.hypot(tx - lx, tz - lz), 0.9 * dt);
						lx += Math.sin(a) * step;
						lz += Math.cos(a) * step;
						depth = 1.2;
						if (timer < 0 && boatDistance(boat, lx, lz) > 8) {
							state = "surfacing";
							timer = 0.5;
						}
					} else {
						depth = (timer / 0.5) * 1.2;
						if (timer < 0) {
							state = "float";
							timer = (mark.collected ? 30 : 12) + rand() * 14;
							burst(mark, lx, lz, 0.55, time);
						}
					}
					const tilt = state === "diving" ? 0.9 : state === "surfacing" ? -0.5 : 0;
					loon.position.set(lx, water - 0.03 - depth, lz);
					loon.rotation.set(tilt, heading, Math.sin(time * 1.7 + mark.seed) * 0.05, "YXZ");
				},
			});
		}

		if (mark.kind === "gulls") {
			const COUNT = 3;
			const geometry = createBirdGeometry().clone();
			geometry.scale(1.25, 1.25, 1.25);

			const gulls = add(new InstancedMesh(geometry, gullMaterial, COUNT));
			gulls.frustumCulled = false;
			gulls.castShadow = true;
			disposables.push(geometry);
			const birds = Array.from({ length: COUNT }, (_, i) => ({
				angle: (i / COUNT) * Math.PI * 2,
				radius: 5 + rand() * 4,
				height: 4 + rand() * 3,
				speed: (0.32 + rand() * 0.15) * (i % 2 ? 1 : -1),
				state: "circle" as "circle" | "plunge" | "sit" | "rise",
				t: 0,
				timer: 6 + rand() * 12,
				x: x,
				y: 5,
				z: z,
				fromX: 0,
				fromY: 0,
				fromZ: 0,
				heading: 0,
			}));
			creatures.push({
				mark,
				update: (dt, time, surface, boat) => {
					birds.forEach((b, i) => {
						const cx = x + Math.cos(b.angle) * b.radius;
						const cz = z + Math.sin(b.angle) * b.radius;
						const cy = b.height + Math.sin(time * 0.7 + i) * 0.4;
						let flapAmount = 1;
						let spread = 1;
						if (b.state === "circle") {
							b.angle += b.speed * dt;
							b.x = cx;
							b.y = cy;
							b.z = cz;
							b.heading = b.angle + (b.speed > 0 ? Math.PI : 0);
							b.timer -= dt;
							if (b.timer < 0 && boatDistance(boat, x, z) > 9) {
								b.state = "plunge";
								b.t = 0;
								b.fromX = b.x;
								b.fromY = b.y;
								b.fromZ = b.z;
							}
							// Gliding between flaps.
							flapAmount = Math.sin(time * 0.9 + i * 2) > 0.2 ? 1 : 0.15;
						} else if (b.state === "plunge") {
							b.t += dt / 0.9;
							const k = Math.min(1, b.t);
							const tx = b.fromX + Math.cos(b.angle + 0.6) * 2;
							const tz = b.fromZ + Math.sin(b.angle + 0.6) * 2;
							b.x = b.fromX + (tx - b.fromX) * k;
							b.z = b.fromZ + (tz - b.fromZ) * k;
							b.y = b.fromY + (surface.heightAt(b.x, b.z, time) - b.fromY) * k * k;
							flapAmount = 0.1;
							spread = 0.4;
							if (k >= 1) {
								b.state = "sit";
								b.timer = 2 + rand() * 4;
								splash(b.x, b.z, 0.55, rand);
								burst(mark, b.x, b.z, 0.75, time);
							}
						} else if (b.state === "sit") {
							b.y = surface.heightAt(b.x, b.z, time) - 0.03;
							flapAmount = 0;
							spread = 0.35;
							b.timer -= dt;
							if (b.timer < 0 || boatDistance(boat, b.x, b.z) < 10) {
								b.state = "rise";
								b.t = 0;
								b.fromX = b.x;
								b.fromY = b.y;
								b.fromZ = b.z;
								burst(mark, b.x, b.z, 0.35, time);
							}
						} else {
							b.t += dt / 2.2;
							const k = Math.min(1, b.t);
							const ease = k * k * (3 - 2 * k);
							b.x = b.fromX + (cx - b.fromX) * ease;
							b.z = b.fromZ + (cz - b.fromZ) * ease;
							b.y = b.fromY + (cy - b.fromY) * ease;
							b.angle += b.speed * dt;
							if (k >= 1) {
								b.state = "circle";
								b.timer = (mark.collected ? 30 : 9) + rand() * 14;
							}
						}
						const bank = b.state === "circle" ? -Math.sign(b.speed) * 0.3 : 0;
						const pitch = b.state === "plunge" ? 0.7 : 0;
						position.set(b.x, b.y, b.z);
						euler.set(pitch, b.heading, bank, "YXZ");
						quaternion.setFromEuler(euler);
						scale.set(spread, 0.12 + 0.88 * flapAmount, 1);
						matrix.compose(position, quaternion, scale);
						gulls.setMatrixAt(i, matrix);
					});
					gulls.instanceMatrix.needsUpdate = true;
				},
			});
		}
	}

	return {
		spots: marks.map((mark) => mark.spot),
		slopeAt,
		setCollected: (ids) => {
			for (const mark of marks) mark.collected = ids.includes(mark.spot.id);
		},
		update: (dt, time, surface, boat) => {
			for (const { mark, f } of floaters) updateFloater(mark, f, dt, time, surface, boat);
			for (const creature of creatures) creature.update(dt, time, surface, boat);
			updateSplashes(dt, surface, time);
		},
		dispose: () => {
			for (const object of objects) scene.remove(object);
			for (const item of disposables) item.dispose();
		},
	};
};
