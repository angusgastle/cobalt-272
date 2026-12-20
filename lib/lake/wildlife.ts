import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
	attribute,
	hash,
	instanceIndex,
	mix,
	positionGeometry,
	positionLocal,
	vec3,
} from "three/tsl";
import {
	BufferAttribute,
	BufferGeometry,
	ConeGeometry,
	CylinderGeometry,
	DoubleSide,
	Euler,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshStandardNodeMaterial,
	Quaternion,
	type Scene,
	Sphere,
	SphereGeometry,
	Vector3,
} from "three/webgpu";
import { mulberry32 } from "./noise";
import { shoreDistance, terrainHeight } from "./terrain";
import type { FloatUniform } from "./types";

/*
 * Procedural stand-in birds and fish (see vegetation.ts for why).
 * Motion is steered on the CPU, which is plenty at these counts; the
 * wing flap and the swimming wiggle run in the vertex shader.
 */

type TimeNode = FloatUniform;

export const withWeight = (
	geometry: BufferGeometry,
	weight: (x: number, y: number, z: number) => number
) => {
	const g = geometry.index ? geometry.toNonIndexed() : geometry;
	g.deleteAttribute("uv");
	const position = g.getAttribute("position");
	const data = new Float32Array(position.count);
	for (let i = 0; i < position.count; i++) {
		data[i] = weight(position.getX(i), position.getY(i), position.getZ(i));
	}
	g.setAttribute("weight", new BufferAttribute(data, 1));
	return g;
};

/** Flying bird, nose toward +z, wingspan about 0.9 m. */
export const createBirdGeometry = () => {
	const body = new SphereGeometry(1, 8, 6);
	body.scale(0.055, 0.05, 0.19);

	const wing = new BufferGeometry();
	const span = 0.45;
	// Two swept triangles per side.
	const v = [
		[0.03, 0, 0.07],
		[0.03, 0, -0.07],
		[span * 0.55, 0, 0.02],
		[span * 0.55, 0, -0.09],
		[span, 0, -0.07],
	];
	const tris = [0, 2, 1, 1, 2, 3, 2, 4, 3];
	const positions: number[] = [];
	for (const side of [1, -1]) {
		for (const i of tris) positions.push(v[i][0] * side, v[i][1], v[i][2]);
	}
	wing.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
	wing.computeVertexNormals();

	return mergeGeometries([
		withWeight(body, () => 0),
		withWeight(wing, (x) => Math.max(0, (Math.abs(x) - 0.03) / (span - 0.03))),
	]);
};

/** Standing wader, about 1 m tall, facing +z. */
const createWaderGeometry = () => {
	const parts: BufferGeometry[] = [];
	const body = new SphereGeometry(1, 10, 8);
	body.scale(0.1, 0.11, 0.22);
	body.rotateX(-0.35);
	body.translate(0, 0.52, 0);
	parts.push(body);

	const neck = new CylinderGeometry(0.018, 0.028, 0.34, 6);
	neck.rotateX(0.25);
	neck.translate(0, 0.76, 0.19);
	parts.push(neck);

	const head = new SphereGeometry(0.04, 8, 6);
	head.translate(0, 0.94, 0.24);
	parts.push(head);

	const beak = new ConeGeometry(0.014, 0.14, 5);
	beak.rotateX(Math.PI / 2);
	beak.translate(0, 0.93, 0.34);
	parts.push(beak);

	for (const side of [-0.035, 0.035]) {
		const leg = new CylinderGeometry(0.008, 0.008, 0.46, 4);
		leg.translate(side, 0.22, 0.02);
		parts.push(leg);
	}
	return mergeGeometries(parts.map((p) => withWeight(p, () => 0)));
};

/** Fish, nose toward +z, about 0.3 m long. */
export const createFishGeometry = () => {
	const body = new SphereGeometry(1, 10, 6);
	body.scale(0.028, 0.055, 0.14);

	const tail = new BufferGeometry();
	tail.setAttribute(
		"position",
		new BufferAttribute(new Float32Array([0, 0, -0.12, 0, 0.06, -0.22, 0, -0.06, -0.22]), 3)
	);
	tail.computeVertexNormals();

	const wiggle = (_x: number, _y: number, z: number) => Math.min(1, Math.max(0, (0.1 - z) / 0.32));
	return mergeGeometries([withWeight(body, wiggle), withWeight(tail, wiggle)]);
};

/** A dragonfly, nose toward +z: a slim body and two pairs of wings, about 9 cm long. */
const createDragonflyGeometry = () => {
	const body = new CylinderGeometry(0.004, 0.0025, 0.085, 5);
	body.rotateX(Math.PI / 2);
	const head = new SphereGeometry(0.007, 6, 4);
	head.translate(0, 0, 0.045);
	const wings = new BufferGeometry();
	const positions: number[] = [];
	for (const [z, span, chord] of [
		[0.022, 0.058, 0.011],
		[0.008, 0.052, 0.012],
	]) {
		for (const side of [1, -1]) {
			positions.push(0, 0, z + chord / 2, side * span, 0.002, z, 0, 0, z - chord / 2);
		}
	}
	wings.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
	wings.computeVertexNormals();
	return mergeGeometries([
		withWeight(body, () => 0),
		withWeight(head, () => 0),
		withWeight(wings, (x) => Math.min(1, Math.abs(x) / 0.05)),
	]);
};

interface Dragonfly {
	homeX: number;
	homeY: number;
	homeZ: number;
	/** How far it strays from home, and how big it is. */
	range: number;
	size: number;
	x: number;
	y: number;
	z: number;
	fromX: number;
	fromY: number;
	fromZ: number;
	toX: number;
	toY: number;
	toZ: number;
	/** 0..1 through the current dart, and how long it takes. */
	t: number;
	dart: number;
	/** Seconds left hovering before the next dart. */
	hover: number;
	heading: number;
}

/** A fish clearing the water: where, which way, and how far through. */
interface Leap {
	x: number;
	z: number;
	heading: number;
	length: number;
	height: number;
	age: number;
	duration: number;
}

interface Bird {
	cx: number;
	cz: number;
	rx: number;
	rz: number;
	height: number;
	speed: number;
	phase: number;
}

interface Fish {
	x: number;
	y: number;
	z: number;
	heading: number;
	speed: number;
	turn: number;
	depthBias: number;
}

/** A swimming duck, beak toward +z; about 0.5 m long. Ducklings are this scaled down. */
const createDuckGeometry = () => {
	const body = new SphereGeometry(1, 12, 8);
	body.scale(0.13, 0.085, 0.24);
	body.translate(0, 0.035, 0);
	// The tail tips up at the back.
	const tail = new ConeGeometry(0.06, 0.14, 6);
	tail.rotateX(-Math.PI / 2 - 0.5);
	tail.translate(0, 0.08, -0.22);
	const neck = new CylinderGeometry(0.035, 0.05, 0.14, 8);
	neck.translate(0, 0.14, 0.15);
	const head = new SphereGeometry(0.055, 10, 8);
	head.scale(0.9, 0.9, 1.15);
	head.translate(0, 0.22, 0.17);
	const beak = new ConeGeometry(0.022, 0.08, 6);
	beak.rotateX(Math.PI / 2);
	beak.scale(1, 0.5, 1);
	beak.translate(0, 0.21, 0.25);
	return mergeGeometries([
		withWeight(body, () => 0),
		withWeight(tail, () => 0),
		withWeight(neck, () => 0.5),
		withWeight(head, () => 1),
		withWeight(beak, () => 2),
	]);
};

export interface Wildlife {
	update: (dt: number, time: number) => void;
	/** Where the mother duck is paddling, for the rings she leaves. */
	duckAt: () => { x: number; z: number };
	/** A random fish position, for surface rings. */
	randomFish: () => { x: number; z: number; depth: number };
	dispose: () => void;
}

export const createWildlife = (
	scene: Scene,
	time: TimeNode,
	birdCount: number,
	fishCount: number,
	/** A fish has broken the surface (leaping out, or falling back) here. */
	onSplash?: (x: number, z: number, strength: number) => void
): Wildlife => {
	const rand = mulberry32(99);
	const matrix = new Matrix4();
	const quaternion = new Quaternion();
	const euler = new Euler();
	const position = new Vector3();
	const one = new Vector3(1, 1, 1);
	const scale = new Vector3();

	// ── Birds in flight ─────────────────────────────────────
	const weight = attribute("weight", "float");
	const birdMaterial = new MeshStandardNodeMaterial();
	birdMaterial.roughness = 0.8;
	birdMaterial.side = DoubleSide;
	birdMaterial.colorNode = mix(
		vec3(0.75, 0.75, 0.73),
		vec3(0.12, 0.12, 0.13),
		weight.mul(0.8).add(0.1)
	);
	const flapPhase = hash(instanceIndex).mul(6.283);
	const flap = time.mul(9).add(flapPhase).sin();
	birdMaterial.positionNode = positionLocal.add(vec3(0, weight.mul(weight).mul(flap).mul(0.2), 0));

	const birdMesh = new InstancedMesh(createBirdGeometry(), birdMaterial, birdCount);
	birdMesh.boundingSphere = new Sphere(new Vector3(10, 15, -90), 175);
	birdMesh.frustumCulled = true;
	birdMesh.castShadow = true;
	scene.add(birdMesh);

	const birds: Bird[] = [];
	for (let i = 0; i < birdCount; i++) {
		const low = i < 2;
		birds.push({
			cx: -6 + rand() * 30,
			cz: low ? -34 - rand() * 20 : -90 - rand() * 80,
			rx: low ? 20 + rand() * 12 : 45 + rand() * 50,
			rz: low ? 14 + rand() * 8 : 30 + rand() * 40,
			height: low ? 0.9 + rand() * 0.9 : 9 + rand() * 22,
			speed: (low ? 0.2 : 0.11) * (rand() < 0.5 ? 1 : -1) * (0.8 + rand() * 0.4),
			phase: rand() * Math.PI * 2,
		});
	}

	// ── Waders at the near shore ────────────────────────────
	const waderMaterial = new MeshStandardNodeMaterial();
	waderMaterial.roughness = 0.75;
	waderMaterial.colorNode = mix(
		vec3(0.16, 0.17, 0.2),
		vec3(0.62, 0.65, 0.7),
		positionGeometry.y.smoothstep(0.3, 0.6)
	);
	const waderGeometry = createWaderGeometry();
	const waders: Mesh[] = [];
	const waderSpots: Array<[number, number, number]> = [
		[-1, -17, 1.9],
		[-1, -31, 2.3],
		[1, -9, -2.4],
	];
	for (const [side, z, yaw] of waderSpots) {
		// Walk in from the bank until the water is ankle deep.
		let x = side * 34;
		for (let step = 0; step < 200; step++) {
			if (shoreDistance(x, z) < -0.45) break;
			x -= side * 0.2;
		}
		const wader = new Mesh(waderGeometry, waderMaterial);
		wader.position.set(x, terrainHeight(x, z) - 0.02, z);
		wader.rotation.y = yaw;
		wader.scale.setScalar(1.05);
		wader.castShadow = true;
		scene.add(wader);
		waders.push(wader);
	}

	// ── Fish in the shallows ────────────────────────────────
	const fishMaterial = new MeshStandardNodeMaterial();
	fishMaterial.roughness = 0.5;
	fishMaterial.side = DoubleSide;
	fishMaterial.colorNode = mix(
		vec3(0.05, 0.07, 0.04),
		vec3(0.2, 0.2, 0.13),
		positionGeometry.y.smoothstep(0.03, -0.05)
	);
	const swimPhase = hash(instanceIndex).mul(6.283);
	fishMaterial.positionNode = positionLocal.add(
		vec3(
			time.mul(7).add(swimPhase).add(positionGeometry.z.mul(14)).sin().mul(weight).mul(0.035),
			0,
			0
		)
	);

	const fishMesh = new InstancedMesh(createFishGeometry(), fishMaterial, fishCount);
	const schoolCentre = { x: 2, z: -3 };
	const schoolRadius = 13;
	fishMesh.boundingSphere = new Sphere(
		new Vector3(schoolCentre.x, -0.8, schoolCentre.z),
		schoolRadius + 3
	);
	fishMesh.frustumCulled = true;
	scene.add(fishMesh);
	const fish: Fish[] = [];
	while (fish.length < fishCount) {
		const x = schoolCentre.x + (rand() - 0.5) * 2 * schoolRadius;
		const z = schoolCentre.z + (rand() - 0.5) * 2 * schoolRadius;
		if (shoreDistance(x, z) > -3) continue;
		fish.push({
			x,
			y: -0.5,
			z,
			heading: rand() * Math.PI * 2,
			speed: 0.25 + rand() * 0.35,
			turn: (rand() - 0.5) * 0.6,
			depthBias: 0.25 + rand() * 0.5,
		});
	}

	// ── A duck and her ducklings ────────────────────────────
	// They paddle a slow loop through the shallows off the near bank, the
	// young strung out behind her, each bobbing and nosing on its own.
	const duckMaterial = new MeshStandardNodeMaterial();
	duckMaterial.roughness = 0.85;
	duckMaterial.colorNode = mix(
		mix(vec3(0.19, 0.12, 0.06), vec3(0.32, 0.22, 0.11), positionGeometry.y.smoothstep(0.0, 0.1)),
		vec3(0.42, 0.24, 0.05),
		weight.smoothstep(1.5, 1.8)
	);
	const ducklingMaterial = new MeshStandardNodeMaterial();
	ducklingMaterial.roughness = 0.9;
	ducklingMaterial.colorNode = mix(
		vec3(0.17, 0.13, 0.07),
		vec3(0.62, 0.52, 0.22),
		positionGeometry.y.smoothstep(0.02, 0.16).mul(0.7)
	);
	const duckGeometry = createDuckGeometry();
	const loop = { x: 2.5, z: -1, rx: 7, rz: 4 };
	// Pull the loop in until every point on it is well off the bank.
	for (let tries = 0; tries < 30; tries++) {
		let dry = false;
		for (let k = 0; k < 48 && !dry; k++) {
			const a = (k / 48) * Math.PI * 2;
			dry = shoreDistance(loop.x + Math.cos(a) * loop.rx, loop.z + Math.sin(a) * loop.rz) > -1.6;
		}
		if (!dry) break;
		loop.rx *= 0.9;
		loop.rz *= 0.9;
	}
	const ducks: Mesh[] = [];
	for (let i = 0; i < 5; i++) {
		const duck = new Mesh(duckGeometry, i === 0 ? duckMaterial : ducklingMaterial);
		duck.scale.setScalar(i === 0 ? 1 : 0.42);
		duck.castShadow = true;
		duck.rotation.order = "YXZ";
		scene.add(duck);
		ducks.push(duck);
	}
	const loopLength = Math.PI * (loop.rx + loop.rz);
	const duckPoint = (s: number) => {
		const a = (s / loopLength) * Math.PI * 2;
		return { x: loop.x + Math.cos(a) * loop.rx, z: loop.z + Math.sin(a) * loop.rz };
	};

	// ── Dragonflies over the reeds ──────────────────────────
	// Each keeps to its own patch of the near shallows: it hangs in the air,
	// then darts a metre or two and hangs again. The wings beat faster than
	// the frame rate, which leaves them a shimmer, as a camera sees them.
	const dragonflyMaterial = new MeshStandardNodeMaterial();
	dragonflyMaterial.roughness = 0.35;
	dragonflyMaterial.metalness = 0.4;
	dragonflyMaterial.side = DoubleSide;
	// An electric blue-green body and pale, glassy wings that catch the light.
	const wingShare = weight.smoothstep(0.2, 0.6);
	dragonflyMaterial.colorNode = mix(vec3(0.02, 0.32, 0.42), vec3(0.82, 0.86, 0.84), wingShare);
	dragonflyMaterial.emissiveNode = vec3(0.0, 0.05, 0.06).mul(wingShare.oneMinus());
	const beat = time.mul(55).add(hash(instanceIndex).mul(6.283)).sin();
	dragonflyMaterial.positionNode = positionLocal.add(vec3(0, weight.mul(beat).mul(0.016), 0));
	const dragonflies: Dragonfly[] = [];
	const addDragonfly = (x: number, y: number, z: number, range: number, size: number) =>
		dragonflies.push({
			homeX: x,
			homeY: y,
			homeZ: z,
			range,
			size,
			x,
			y,
			z,
			fromX: x,
			fromY: y,
			fromZ: z,
			toX: x,
			toY: y,
			toZ: z,
			t: 1,
			dart: 0.3,
			hover: rand() * 2,
			heading: rand() * Math.PI * 2,
		});
	// Most keep to the reeds along the waterline.
	for (let tries = 0; dragonflies.length < 6 && tries < 4000; tries++) {
		const x = -14 + rand() * 30;
		const z = -14 + rand() * 24;
		const s = shoreDistance(x, z);
		if (s < -2.5 || s > 0.4) continue;
		addDragonfly(x, 0.6, z, 1.6, 1.5);
	}
	// A few come and look at whoever is on the bank: they patrol a few
	// metres in front of the bank camera, where they are big enough to see.
	for (let i = 0; i < 2; i++) {
		addDragonfly(-2.4 + rand() * 5.4, 1.7 + rand() * 0.8, 4.8 + rand() * 3.4, 1.2, 1.9);
	}
	const dragonflyMesh = new InstancedMesh(
		createDragonflyGeometry(),
		dragonflyMaterial,
		Math.max(1, dragonflies.length)
	);
	dragonflyMesh.count = dragonflies.length;
	dragonflyMesh.frustumCulled = false;
	scene.add(dragonflyMesh);

	// ── A fish leaping clear ────────────────────────────────
	const leaper = new Mesh(createFishGeometry(), fishMaterial);
	leaper.scale.setScalar(1.7);
	leaper.rotation.order = "YXZ";
	leaper.visible = false;
	leaper.castShadow = true;
	scene.add(leaper);
	let leap: Leap | null = null;
	let nextLeap = 6 + rand() * 8;

	const update = (dt: number, t: number) => {
		for (let i = 0; i < dragonflies.length; i++) {
			const d = dragonflies[i];
			if (d.t < 1) {
				d.t = Math.min(1, d.t + dt / d.dart);
				const e = d.t * d.t * (3 - 2 * d.t);
				d.x = d.fromX + (d.toX - d.fromX) * e;
				d.y = d.fromY + (d.toY - d.fromY) * e;
				d.z = d.fromZ + (d.toZ - d.fromZ) * e;
			} else {
				d.hover -= dt;
			}
			if (d.t >= 1 && d.hover <= 0) {
				// Off to somewhere new, never far from home.
				d.fromX = d.x;
				d.fromY = d.y;
				d.fromZ = d.z;
				d.toX = d.homeX + (rand() - 0.5) * 2 * d.range;
				d.toZ = d.homeZ + (rand() - 0.5) * 2 * d.range;
				d.toY = Math.max(0.25, d.homeY + (rand() - 0.5) * 0.7);
				d.heading = Math.atan2(d.toX - d.x, d.toZ - d.z);
				d.t = 0;
				d.dart = 0.25 + rand() * 0.35;
				d.hover = 0.6 + rand() * 2.6;
			}
			// Hovering is never quite still.
			position.set(
				d.x + Math.sin(t * 7.1 + i) * 0.015,
				d.y + Math.sin(t * 5.3 + i * 2) * 0.02,
				d.z + Math.cos(t * 6.4 + i) * 0.015
			);
			euler.set(0, d.heading + Math.sin(t * 1.3 + i) * 0.2, 0, "YXZ");
			quaternion.setFromEuler(euler);
			scale.setScalar(d.size);
			matrix.compose(position, quaternion, scale);
			dragonflyMesh.setMatrixAt(i, matrix);
		}
		dragonflyMesh.instanceMatrix.needsUpdate = true;

		nextLeap -= dt;
		if (!leap && nextLeap <= 0 && fish.length) {
			nextLeap = 7 + rand() * 12;
			const f = fish[Math.floor(rand() * fish.length)];
			leap = {
				x: f.x,
				z: f.z,
				heading: f.heading,
				length: 0.6 + rand() * 0.5,
				height: 0.35 + rand() * 0.3,
				age: 0,
				duration: 0.62 + rand() * 0.2,
			};
			onSplash?.(f.x, f.z, 0.028);
		}
		if (leap) {
			leap.age += dt;
			const k = Math.min(1, leap.age / leap.duration);
			const fx = Math.sin(leap.heading);
			const fz = Math.cos(leap.heading);
			leaper.visible = true;
			leaper.position.set(
				leap.x + fx * leap.length * k,
				-0.12 + (leap.height + 0.12) * 4 * k * (1 - k),
				leap.z + fz * leap.length * k
			);
			// Nose up on the way out, nose down on the way in.
			leaper.rotation.set(-(1 - 2 * k) * 0.9, leap.heading, Math.sin(k * 9) * 0.15);
			if (k >= 1) {
				onSplash?.(leap.x + fx * leap.length, leap.z + fz * leap.length, 0.034);
				leap = null;
				leaper.visible = false;
			}
		}

		const lead = t * 0.32;
		for (let i = 0; i < ducks.length; i++) {
			// Each duckling trails the one ahead, weaving a little.
			const s = lead - (i === 0 ? 0 : 0.55 + i * 0.42) + Math.sin(t * 0.7 + i * 2.1) * 0.08;
			const here = duckPoint(s);
			const ahead = duckPoint(s + 0.1);
			const sway = i === 0 ? 0 : Math.sin(t * 0.9 + i * 1.7) * 0.18;
			const heading = Math.atan2(ahead.x - here.x, ahead.z - here.z);
			const duck = ducks[i];
			duck.position.set(
				here.x + Math.cos(heading) * sway,
				-0.035 + Math.sin(t * 2.1 + i * 1.3) * 0.012,
				here.z - Math.sin(heading) * sway
			);
			// Now and then a duckling ducks its head under.
			const dip = Math.max(0, Math.sin(t * 0.37 + i * 2.9) - 0.93) * 6;
			duck.rotation.set(
				dip * 0.7 + Math.sin(t * 1.7 + i) * 0.04,
				heading + Math.sin(t * 0.5 + i) * 0.15,
				0
			);
		}

		for (let i = 0; i < birds.length; i++) {
			const b = birds[i];
			const a = b.phase + t * b.speed;
			const x = b.cx + Math.cos(a) * b.rx;
			const z = b.cz + Math.sin(a) * b.rz;
			const dx = -Math.sin(a) * b.rx * b.speed;
			const dz = Math.cos(a) * b.rz * b.speed;
			const y = b.height + Math.sin(t * 0.6 + b.phase) * 0.25;
			position.set(x, y, z);
			euler.set(0, Math.atan2(dx, dz), -Math.sign(b.speed) * 0.25, "YXZ");
			quaternion.setFromEuler(euler);
			matrix.compose(position, quaternion, one);
			birdMesh.setMatrixAt(i, matrix);
		}
		birdMesh.instanceMatrix.needsUpdate = true;

		for (let i = 0; i < fish.length; i++) {
			const f = fish[i];
			// Wander, and steer back when leaving the school area or nearing the bank.
			f.turn += (rand() - 0.5) * dt * 2.2;
			f.turn *= 1 - dt * 0.8;
			const toCentre = Math.atan2(schoolCentre.x - f.x, schoolCentre.z - f.z);
			const away = Math.hypot(f.x - schoolCentre.x, f.z - schoolCentre.z) > schoolRadius;
			const shallow =
				shoreDistance(f.x + Math.sin(f.heading) * 1.5, f.z + Math.cos(f.heading) * 1.5) > -2.2;
			if (away || shallow) {
				let diff = toCentre - f.heading;
				diff = Math.atan2(Math.sin(diff), Math.cos(diff));
				f.heading += diff * dt * 1.6;
			} else {
				f.heading += f.turn * dt;
			}
			f.x += Math.sin(f.heading) * f.speed * dt;
			f.z += Math.cos(f.heading) * f.speed * dt;
			const bed = terrainHeight(f.x, f.z);
			const targetY = Math.min(-0.18, bed * f.depthBias + (bed + 0.14) * (1 - f.depthBias));
			f.y += (targetY - f.y) * Math.min(1, dt * 1.5);

			position.set(f.x, f.y, f.z);
			euler.set(0, f.heading, 0);
			quaternion.setFromEuler(euler);
			const s = 0.8 + (i % 5) * 0.12;
			scale.set(s, s, s);
			matrix.compose(position, quaternion, scale);
			fishMesh.setMatrixAt(i, matrix);
		}
		fishMesh.instanceMatrix.needsUpdate = true;
	};

	update(0, 0);

	return {
		update,
		duckAt: () => ({ x: ducks[0].position.x, z: ducks[0].position.z }),
		randomFish: () => {
			const f = fish[Math.floor(rand() * fish.length)];
			return { x: f.x, z: f.z, depth: -f.y };
		},
		dispose: () => {
			scene.remove(birdMesh, fishMesh, ...waders, ...ducks, dragonflyMesh, leaper);
			dragonflyMesh.geometry.dispose();
			dragonflyMesh.dispose();
			dragonflyMaterial.dispose();
			leaper.geometry.dispose();
			duckGeometry.dispose();
			duckMaterial.dispose();
			ducklingMaterial.dispose();
			for (const mesh of [birdMesh, fishMesh]) {
				mesh.geometry.dispose();
				mesh.dispose();
			}
			waderGeometry.dispose();
			birdMaterial.dispose();
			waderMaterial.dispose();
			fishMaterial.dispose();
		},
	};
};
