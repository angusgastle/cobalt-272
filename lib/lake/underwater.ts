import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
	attribute,
	cameraPosition,
	cameraWorldMatrix,
	float,
	hash,
	instanceIndex,
	mix,
	mrt,
	normalWorld,
	output,
	positionGeometry,
	positionLocal,
	positionWorld,
	smoothstep,
	step,
	texture,
	uv,
	vec2,
	vec3,
	vec4,
} from "three/tsl";
import {
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	CylinderGeometry,
	DoubleSide,
	DynamicDrawUsage,
	Euler,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	Quaternion,
	type Scene,
	type Texture,
	Vector3,
} from "three/webgpu";
import { mulberry32 } from "./noise";
import type { Atmosphere } from "./sky";
import { shoreDistance, terrainHeight } from "./terrain";
import type { FloatUniform, Vec3Node } from "./types";
import { createFishGeometry } from "./wildlife";

/*
 * What there is to see with the camera under the lake: silt hanging in
 * the water, bubbles off the propellers and the hull, a shoal that keeps
 * near the boat and scatters when it comes too close, a few big fish at
 * the edge of sight, and on the bed a sunken rowboat or two and the
 * stumps of an old dock.
 *
 * The silt and the bubbles are drawn only while the lens is under water:
 * from above they would show through the surface as white specks.
 */

export interface UnderwaterBoat {
	position: Vector3;
	readonly heading: number;
	readonly speed: number;
	readonly throttle: number;
}

export interface Underwater {
	/** `submerged` is 0..1: how far under the surface the lens is. */
	update: (
		dt: number,
		time: number,
		boat: UnderwaterBoat,
		camera: Vector3,
		submerged: number
	) => void;
	dispose: () => void;
}

/** The four corners of `count` camera-facing squares, each vertex carrying its square's data. */
const createQuads = (count: number) => {
	const geometry = new BufferGeometry();
	const corners = new Float32Array(count * 12);
	const index: number[] = [];
	for (let i = 0; i < count; i++) {
		corners.set([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], i * 12);
		const v = i * 4;
		index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
	}
	geometry.setAttribute("position", new BufferAttribute(corners, 3));
	geometry.setIndex(index);
	return geometry;
};

/** Turn a square to face the lens: its centre, and its half-size in metres. */
const facing = (centre: Vec3Node, size: ReturnType<typeof float>) => {
	const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz;
	const upward = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz;
	return centre.add(
		right.mul(positionGeometry.x).add(upward.mul(positionGeometry.y)).mul(size)
	) as Vec3Node;
};

/** A clinker rowboat about 3.4 m long, bow toward +x, keel on y = 0, open at the top. */
const createRowboatGeometry = () => {
	const length = 3.4;
	const stations = 12;
	const positions: number[] = [];
	const coords: number[] = [];
	const index: number[] = [];
	const across = 5;
	for (let i = 0; i <= stations; i++) {
		const t = i / stations;
		const beam = 0.62 * Math.sqrt(Math.max(0, 1 - t ** 2.4));
		const keel = 0.07 * t ** 3;
		const sheer = 0.42 + 0.16 * t * t;
		const section: [number, number][] = [
			[-beam, sheer],
			[-beam * 0.8, keel + 0.13],
			[0, keel],
			[beam * 0.8, keel + 0.13],
			[beam, sheer],
		];
		for (let k = 0; k < across; k++) {
			positions.push((t - 0.5) * length, section[k][1], section[k][0]);
			coords.push(t * 3, k / (across - 1));
		}
		if (i < stations) {
			for (let k = 0; k < across - 1; k++) {
				const a = i * across + k;
				index.push(a, a + across, a + 1, a + 1, a + across, a + across + 1);
			}
		}
	}
	// The transom closes the stern.
	const centre = positions.length / 3;
	positions.push(-length / 2, 0.42, 0);
	coords.push(0, 0.5);
	for (let k = 0; k < across - 1; k++) index.push(centre, k, k + 1);
	const hull = new BufferGeometry();
	hull.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
	hull.setAttribute("uv", new BufferAttribute(new Float32Array(coords), 2));
	hull.setIndex(index);
	hull.computeVertexNormals();
	// Two thwarts, one knocked askew.
	const parts = [hull];
	for (const [x, width, turn] of [
		[-0.75, 1.08, 0],
		[0.35, 0.96, 0.16],
	]) {
		const thwart = new BoxGeometry(0.2, 0.03, width);
		thwart.rotateY(turn);
		thwart.translate(x, 0.3, 0);
		parts.push(thwart);
	}
	const merged = mergeGeometries(parts);
	for (const part of parts) part.dispose();
	return merged;
};

/** The nearest point to (x, z), searching outward, where `fits` holds. */
const findNear = (x: number, z: number, reach: number, fits: (x: number, z: number) => boolean) => {
	if (fits(x, z)) return { x, z };
	for (let r = 2; r <= reach; r += 2) {
		const steps = Math.ceil((Math.PI * 2 * r) / 2.5);
		for (let k = 0; k < steps; k++) {
			const a = (k / steps) * Math.PI * 2;
			const px = x + Math.cos(a) * r;
			const pz = z + Math.sin(a) * r;
			if (fits(px, pz)) return { x: px, z: pz };
		}
	}
	return null;
};

interface Swimmer {
	x: number;
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	/** Its own place in the shoal, relative to the shoal's centre. */
	ox: number;
	oy: number;
	oz: number;
	heading: number;
	size: number;
	/** Which way it breaks when the shoal scatters. */
	bolt: number;
}

interface Prowler {
	cx: number;
	cz: number;
	angle: number;
	radius: number;
	depth: number;
	pace: number;
	size: number;
	shown: number;
}

export const createUnderwater = (
	scene: Scene,
	time: FloatUniform,
	noiseTexture: Texture,
	bark: Texture,
	atmosphere: Atmosphere,
	lite: boolean
): Underwater => {
	const rand = mulberry32(5519);
	// Light on anything small and pale hanging in the water.
	const glint = atmosphere.ambient.mul(0.5).add(atmosphere.sunRadiance.g.mul(0.055));
	// No motion vectors: these squares are placed in the shader, so the
	// renderer's idea of where they were a frame ago is wrong, and the motion
	// blur would smear them into streaks. The colour output is named too:
	// on lite devices the scene pass has no MRT of its own, and a material
	// MRT holding only velocity then left the shader with no output at all
	// (a WGSL compile error, and no silt or bubbles).
	const still = () => mrt({ output, velocity: vec4(0, 0, 0, 0) });

	// ── Silt ────────────────────────────────────────────────
	// Specks hanging in a box of water that travels with the lens: each one
	// keeps its place in the lake, and as the lens moves on, those left
	// behind come round again ahead.
	const SILT_BOX = 13;
	// Many and fine: suspended silt, not sparkles.
	const siltCount = lite ? 900 : 2600;
	const siltGeometry = createQuads(siltCount);
	{
		const seeds = new Float32Array(siltCount * 12);
		for (let i = 0; i < siltCount; i++) {
			const s = [rand(), rand(), rand()];
			for (let v = 0; v < 4; v++) seeds.set(s, i * 12 + v * 3);
		}
		siltGeometry.setAttribute("seed", new BufferAttribute(seeds, 3));
	}
	const siltMaterial = new MeshBasicNodeMaterial();
	{
		const seed = attribute("seed", "vec3");
		// A slow set through the water, and each speck's own wandering.
		const wander = vec3(
			time.mul(0.31).add(seed.y.mul(40)).sin(),
			time.mul(0.23).add(seed.z.mul(40)).sin(),
			time.mul(0.27).add(seed.x.mul(40)).sin()
		).mul(0.09);
		const set = vec3(time.mul(0.034), time.mul(-0.011), time.mul(0.021));
		const cell = seed
			.mul(SILT_BOX)
			.add(set)
			.add(wander)
			.sub(cameraPosition)
			.div(SILT_BOX)
			.fract()
			.sub(0.5)
			.mul(SILT_BOX);
		const centre = cameraPosition.add(cell);
		const distance = cell.length();
		// None against the lens, none beyond where the murk would hide them,
		// and none above the surface.
		const shown = smoothstep(6.4, 4.2, distance)
			.mul(smoothstep(0.5, 1.2, distance))
			.mul(step(centre.y, -0.04));
		// Never more than a few pixels across, however near: a speck close to
		// the lens is a blur, not a disc.
		const size = mix(float(0.003), float(0.009), seed.x.mul(17.3).fract().pow(2))
			.mul(distance.div(3.2).min(1))
			.mul(shown);
		siltMaterial.positionNode = facing(centre as Vec3Node, size as ReturnType<typeof float>);
		const twinkle = time.mul(0.9).add(seed.z.mul(90)).sin().mul(0.3).add(0.75);
		siltMaterial.colorNode = vec3(0.6, 0.72, 0.5).mul(glint).mul(twinkle);
		siltMaterial.opacityNode = smoothstep(1.0, 0.7, positionGeometry.xy.length());
		siltMaterial.alphaTest = 0.5;
		siltMaterial.fog = false;
		siltMaterial.mrtNode = still();
	}
	const silt = new Mesh(siltGeometry, siltMaterial);
	silt.frustumCulled = false;
	silt.visible = false;
	silt.userData.mainViewOnly = true;
	scene.add(silt);

	// ── Bubbles ─────────────────────────────────────────────
	// A ring of them, reused in turn: each is let go at a point and a time,
	// and the shader carries it up, wobbling, until it meets the surface.
	const bubbleCount = lite ? 600 : 1400;
	const bubbleGeometry = createQuads(bubbleCount);
	const bubbleOrigin = new BufferAttribute(new Float32Array(bubbleCount * 12), 3);
	// (when it was let go, its own random number)
	const bubbleBorn = new BufferAttribute(new Float32Array(bubbleCount * 8), 2);
	for (let i = 0; i < bubbleCount * 4; i++) bubbleBorn.setXY(i, -1e6, 0);
	bubbleOrigin.setUsage(DynamicDrawUsage);
	bubbleBorn.setUsage(DynamicDrawUsage);
	bubbleGeometry.setAttribute("origin", bubbleOrigin);
	bubbleGeometry.setAttribute("born", bubbleBorn);
	const bubbleMaterial = new MeshBasicNodeMaterial();
	{
		const born = attribute("born", "vec2");
		const origin = attribute("origin", "vec3");
		const age = time.sub(born.x);
		const own = born.y;
		// Big bubbles climb faster than small ones.
		const big = own.mul(13.7).fract();
		const climb = age.mul(big.mul(0.55).add(0.3)).add(age.mul(age).mul(0.06));
		const sway = age.min(1).mul(0.05);
		const centre = origin.add(
			vec3(
				age.mul(5.1).add(own.mul(31)).sin().mul(sway),
				climb,
				age.mul(4.3).add(own.mul(17)).cos().mul(sway)
			)
		);
		const alive = step(0, age)
			.mul(step(age, own.mul(2).add(3)))
			.mul(step(centre.y, -0.02));
		const size = mix(float(0.007), float(0.03), big.mul(big)).mul(age.mul(0.2).add(1)).mul(alive);
		bubbleMaterial.positionNode = facing(centre as Vec3Node, size as ReturnType<typeof float>);
		// A bright rim, a dark middle and one highlight: a bubble, not a dot.
		const r = positionGeometry.xy.length();
		const rim = smoothstep(0.5, 0.9, r);
		const spot = smoothstep(0.34, 0.12, positionGeometry.xy.sub(vec2(-0.3, 0.35)).length());
		bubbleMaterial.colorNode = vec3(0.86, 1, 0.94)
			.mul(glint)
			.mul(rim.mul(1.5).add(spot.mul(2.2)));
		bubbleMaterial.opacityNode = smoothstep(1.0, 0.92, r).mul(rim.max(spot).max(0.42));
		bubbleMaterial.alphaTest = 0.4;
		bubbleMaterial.fog = false;
		bubbleMaterial.mrtNode = still();
	}
	const bubbles = new Mesh(bubbleGeometry, bubbleMaterial);
	bubbles.frustumCulled = false;
	bubbles.visible = false;
	bubbles.userData.mainViewOnly = true;
	scene.add(bubbles);
	let bubbleHead = 0;
	let bubblesDirty = false;
	const release = (x: number, y: number, z: number, now: number) => {
		const own = rand();
		for (let v = 0; v < 4; v++) {
			bubbleOrigin.setXYZ(bubbleHead * 4 + v, x, y, z);
			bubbleBorn.setXY(bubbleHead * 4 + v, now, own);
		}
		bubbleHead = (bubbleHead + 1) % bubbleCount;
		bubblesDirty = true;
	};
	let propOwed = 0;
	let hullOwed = 0;

	// ── Fish ────────────────────────────────────────────────
	const fishMaterial = new MeshStandardNodeMaterial();
	fishMaterial.roughness = 0.35;
	fishMaterial.metalness = 0.25;
	fishMaterial.side = DoubleSide;
	// Dark along the back, silver below, so a turning shoal flashes.
	fishMaterial.colorNode = mix(
		vec3(0.035, 0.06, 0.04),
		vec3(0.5, 0.56, 0.5),
		smoothstep(0.035, -0.03, positionGeometry.y)
	);
	fishMaterial.positionNode = positionLocal.add(
		vec3(
			time
				.mul(9)
				.add(hash(instanceIndex).mul(6.283))
				.add(positionGeometry.z.mul(14))
				.sin()
				.mul(attribute("weight", "float"))
				.mul(0.03),
			0,
			0
		)
	);
	const shoalCount = lite ? 40 : 84;
	const prowlerCount = 3;
	const fishMesh = new InstancedMesh(createFishGeometry(), fishMaterial, shoalCount + prowlerCount);
	fishMesh.frustumCulled = false;
	fishMesh.userData.mainViewOnly = true;
	scene.add(fishMesh);
	const shoal = { x: 0, y: -1.4, z: -30, heading: 2.4, seated: false, alarm: 0 };
	const swimmers: Swimmer[] = [];
	for (let i = 0; i < shoalCount; i++) {
		// A flattened ball, longer than it is deep.
		const a = rand() * Math.PI * 2;
		const r = Math.cbrt(rand());
		const up = (rand() - 0.5) * 2;
		swimmers.push({
			x: 0,
			y: -1.4,
			z: 0,
			vx: 0,
			vy: 0,
			vz: 0,
			ox: Math.cos(a) * r * 2.3,
			oy: up * 0.55,
			oz: Math.sin(a) * r * 1.5,
			heading: 0,
			size: 0.55 + rand() * 0.5,
			bolt: rand() * Math.PI * 2,
		});
	}
	const prowlers: Prowler[] = [];
	for (let i = 0; i < prowlerCount; i++) {
		prowlers.push({
			cx: 0,
			cz: -30,
			angle: rand() * Math.PI * 2,
			radius: 11 + i * 2.6 + rand() * 1.5,
			depth: -2.1 - rand() * 1.4,
			pace: (0.5 + rand() * 0.35) * (i % 2 ? -1 : 1),
			size: 3.4 + rand() * 1.4,
			shown: 0,
		});
	}
	const matrix = new Matrix4();
	const quaternion = new Quaternion();
	const euler = new Euler();
	const position = new Vector3();
	const scale = new Vector3();

	/** Open water with room under the hull, `ahead` metres along `angle` from (x, z). */
	const openWater = (x: number, z: number, angle: number, ahead: number) => {
		for (const turn of [0, 0.6, -0.6, 1.3, -1.3, 2.2, -2.2, Math.PI]) {
			const px = x + Math.sin(angle + turn) * ahead;
			const pz = z + Math.cos(angle + turn) * ahead;
			if (shoreDistance(px, pz) < -7) return { x: px, z: pz };
		}
		return { x, z };
	};

	const swim = (dt: number, time: number, boat: UnderwaterBoat) => {
		const bx = boat.position.x;
		const bz = boat.position.z;
		// The boat's bow points along (-sin h, -cos h).
		const ahead = boat.heading + Math.PI;
		const away = Math.hypot(shoal.x - bx, shoal.z - bz);
		if (!shoal.seated || away > 46) {
			// Left far behind (or never yet placed): the shoal turns up again
			// ahead of the boat, out of sight in the murk.
			const at = openWater(bx, bz, ahead + (rand() - 0.5) * 1.6, shoal.seated ? 24 : 12);
			shoal.x = at.x;
			shoal.z = at.z;
			shoal.seated = true;
			for (const f of swimmers) {
				f.x = shoal.x + f.ox;
				f.z = shoal.z + f.oz;
				f.y = shoal.y + f.oy;
				f.vx = f.vy = f.vz = 0;
			}
		}
		// The shoal ambles along, turning away from the banks, keeping loose
		// company with a boat that is lying quiet and clearing off from one
		// that is not.
		const toBoat = Math.atan2(bx - shoal.x, bz - shoal.z);
		const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
		const close = away < 6.5 && Math.abs(boat.speed) > 1.2;
		shoal.alarm = Math.max(close ? 1 : 0, shoal.alarm - dt * 0.5);
		let want = shoal.heading + Math.sin(time * 0.13) * 0.4;
		if (shoal.alarm > 0.05 || away < 6) want = toBoat + Math.PI;
		else if (away > 15) want = toBoat;
		if (
			shoreDistance(shoal.x + Math.sin(shoal.heading) * 6, shoal.z + Math.cos(shoal.heading) * 6) >
			-6
		) {
			want = shoal.heading + 1.4;
		}
		shoal.heading += wrap(want - shoal.heading) * Math.min(1, dt * (0.7 + shoal.alarm * 2));
		const pace = 0.45 + shoal.alarm * 2.6;
		shoal.x += Math.sin(shoal.heading) * pace * dt;
		shoal.z += Math.cos(shoal.heading) * pace * dt;
		const bed = terrainHeight(shoal.x, shoal.z);
		const level = Math.min(-1, Math.max(bed + 0.9, -2.3 + Math.sin(time * 0.07) * 0.5));
		shoal.y += (level - shoal.y) * Math.min(1, dt * 0.8);

		// The propellers, which is what they run from.
		const px = bx + Math.sin(boat.heading) * 3.6;
		const pz = bz + Math.cos(boat.heading) * 3.6;
		const cos = Math.cos(shoal.heading);
		const sin = Math.sin(shoal.heading);
		for (let i = 0; i < swimmers.length; i++) {
			const f = swimmers[i];
			// Its place in the shoal, turned to the way the shoal is heading,
			// and slowly milling round.
			const mill = time * 0.11 + i;
			const ox = f.ox + Math.sin(mill) * 0.35;
			const oz = f.oz + Math.cos(mill * 0.8) * 0.35;
			const tx = shoal.x + ox * cos + oz * sin;
			const tz = shoal.z - ox * sin + oz * cos;
			const ty = shoal.y + f.oy;
			let wx = (tx - f.x) * 1.3 + Math.sin(shoal.heading) * pace;
			let wy = (ty - f.y) * 1.3;
			let wz = (tz - f.z) * 1.3 + Math.cos(shoal.heading) * pace;
			const limit = 1.4 + shoal.alarm * 3;
			const fast = Math.hypot(wx, wy, wz);
			if (fast > limit) {
				wx *= limit / fast;
				wy *= limit / fast;
				wz *= limit / fast;
			}
			// Scatter: away from whichever is nearer of hull and propellers,
			// each fish breaking its own way, the nearest hardest.
			for (const [hx, hz] of [
				[bx, bz],
				[px, pz],
			]) {
				const dx = f.x - hx;
				const dz = f.z - hz;
				const d = Math.hypot(dx, dz);
				if (d < 5.5) {
					const fright = ((5.5 - d) / 5.5) ** 1.5 * (1.5 + Math.min(4, Math.abs(boat.speed)));
					const a = Math.atan2(dx, dz) + Math.sin(f.bolt) * 0.9;
					wx += Math.sin(a) * fright * 2.2;
					wz += Math.cos(a) * fright * 2.2;
					wy -= fright * (0.5 + 0.5 * Math.cos(f.bolt));
				}
			}
			const ease = Math.min(1, dt * 3.2);
			f.vx += (wx - f.vx) * ease;
			f.vy += (wy - f.vy) * ease;
			f.vz += (wz - f.vz) * ease;
			f.x += f.vx * dt;
			f.y += f.vy * dt;
			f.z += f.vz * dt;
			const floor = terrainHeight(f.x, f.z) + 0.25;
			f.y = Math.min(-0.3, Math.max(floor, f.y));
			const going = Math.hypot(f.vx, f.vz);
			if (going > 0.05) {
				f.heading += wrap(Math.atan2(f.vx, f.vz) - f.heading) * Math.min(1, dt * 7);
			}
			position.set(f.x, f.y, f.z);
			euler.set(-Math.atan2(f.vy, Math.max(going, 0.2)) * 0.7, f.heading, 0, "YXZ");
			quaternion.setFromEuler(euler);
			// Out of water too shallow to hold them.
			const s = floor > -0.4 ? 0 : f.size;
			scale.set(s, s, s);
			matrix.compose(position, quaternion, scale);
			fishMesh.setMatrixAt(i, matrix);
		}

		// The big fish: slow circles a dozen metres out, where the murk leaves
		// only their shapes. Their circle trails after the boat at its own
		// pace, and is picked up and set down ahead when left far behind.
		for (let i = 0; i < prowlers.length; i++) {
			const p = prowlers[i];
			const dx = bx - p.cx;
			const dz = bz - p.cz;
			const d = Math.hypot(dx, dz);
			if (d > 55) {
				const at = openWater(bx, bz, ahead, 20);
				p.cx = at.x;
				p.cz = at.z;
				p.shown = 0;
			} else if (d > 0.5) {
				const step = Math.min(d, 1.1 * dt);
				p.cx += (dx / d) * step;
				p.cz += (dz / d) * step;
			}
			p.angle += (p.pace / p.radius) * dt;
			const x = p.cx + Math.sin(p.angle) * p.radius;
			const z = p.cz + Math.cos(p.angle) * p.radius;
			const floor = terrainHeight(x, z);
			// Only where there is depth enough to hide in.
			const room = floor < -2.2 ? 1 : 0;
			p.shown += (room - p.shown) * Math.min(1, dt * 0.8);
			position.set(x, Math.max(floor + 0.6, p.depth + Math.sin(time * 0.05 + i * 2) * 0.4), z);
			euler.set(0, p.angle + (p.pace > 0 ? Math.PI / 2 : -Math.PI / 2), 0, "YXZ");
			quaternion.setFromEuler(euler);
			const s = p.size * p.shown;
			scale.set(s, s * 1.15, s);
			matrix.compose(position, quaternion, scale);
			fishMesh.setMatrixAt(shoalCount + i, matrix);
		}
		fishMesh.instanceMatrix.needsUpdate = true;
	};

	// ── On the bed: things to find ──────────────────────────
	// Old wood: grey where it stands dry, dark and slimed with algae below.
	const woodMaterial = new MeshStandardNodeMaterial();
	woodMaterial.side = DoubleSide;
	{
		const noise = (metres: number) =>
			texture(noiseTexture, positionWorld.xz.add(positionWorld.y.mul(0.37)).div(metres));
		const grain = texture(bark, uv()).rgb;
		const grey = mix(grain, vec3(grain.dot(vec3(0.3333))), 0.7)
			.mul(vec3(1.9, 1.8, 1.6))
			.mul(noise(0.7).g.mul(0.45).add(0.7));
		const slime = mix(vec3(0.05, 0.09, 0.04), vec3(0.16, 0.22, 0.09), noise(0.5).r);
		// Silt settles on whatever faces up.
		const silted = smoothstep(0.3, 0.9, normalWorld.y).mul(0.55);
		const sunk = mix(
			mix(grey.mul(0.5), slime, noise(1.3).b.mul(0.5).add(0.45)),
			vec3(0.2, 0.2, 0.13),
			silted
		);
		woodMaterial.colorNode = mix(grey, sunk, smoothstep(0.05, -0.35, positionWorld.y));
		woodMaterial.roughness = 0.9;
	}
	const finds: Mesh[] = [];
	const rowboatGeometry = createRowboatGeometry();
	for (const [ax, az, yaw, heel] of [
		[5, -44, 0.7, 0.42],
		[34, -104, 2.3, -0.3],
		[-58, -150, 4.1, 1.05],
	]) {
		const at = findNear(ax, az, 46, (x, z) => {
			const bed = terrainHeight(x, z);
			return bed < -2.5 && bed > -4.2 && shoreDistance(x, z) < -6;
		});
		if (!at) continue;
		const wreck = new Mesh(rowboatGeometry, woodMaterial);
		// Settled into the silt, heeled over as it came to rest.
		wreck.position.set(at.x, terrainHeight(at.x, at.z) - 0.1 + Math.abs(heel) * 0.22, at.z);
		wreck.rotation.set(heel, yaw, 0.06, "YXZ");
		wreck.receiveShadow = true;
		wreck.userData.mainViewOnly = true;
		scene.add(wreck);
		finds.push(wreck);
	}
	// The old dock: a line of posts running out from the bank. The first
	// stand proud at the water's edge, inshore of where the hull can go; the
	// rest have rotted off well below the keel.
	const postGeometry = new CylinderGeometry(0.1, 0.13, 1, 8, 1, false);
	postGeometry.translate(0, 0.5, 0);
	const posts = new InstancedMesh(postGeometry, woodMaterial, 16);
	let postCount = 0;
	{
		const foot = findNear(21, -60, 40, (x, z) => {
			const s = shoreDistance(x, z);
			return s > -0.7 && s < -0.3;
		});
		if (foot) {
			// Straight out from the bank: down the slope of the shore distance.
			const gx = shoreDistance(foot.x + 1, foot.z) - shoreDistance(foot.x - 1, foot.z);
			const gz = shoreDistance(foot.x, foot.z + 1) - shoreDistance(foot.x, foot.z - 1);
			const g = Math.hypot(gx, gz) || 1;
			const [ox, oz] = [-gx / g, -gz / g];
			for (let row = 0; row < 8; row++) {
				for (const side of [-0.8, 0.8]) {
					const out = row * 2.1;
					const x = foot.x + ox * out - oz * side + (rand() - 0.5) * 0.15;
					const z = foot.z + oz * out + ox * side + (rand() - 0.5) * 0.15;
					const bed = terrainHeight(x, z);
					const inshore = shoreDistance(x, z) > -2;
					if (!inshore && bed > -2.1) continue;
					if (rand() < 0.18) continue;
					const top = inshore ? 0.45 + rand() * 0.45 : -1.35 - rand() * 0.5;
					position.set(x, bed - 0.4, z);
					euler.set((rand() - 0.5) * 0.16, rand() * 6.28, (rand() - 0.5) * 0.16);
					quaternion.setFromEuler(euler);
					const girth = 0.9 + rand() * 0.4;
					scale.set(girth, top - bed + 0.4, girth);
					matrix.compose(position, quaternion, scale);
					posts.setMatrixAt(postCount++, matrix);
				}
			}
		}
	}
	posts.count = postCount;
	posts.instanceMatrix.needsUpdate = true;
	posts.frustumCulled = false;
	posts.castShadow = true;
	posts.receiveShadow = true;
	scene.add(posts);

	const update: Underwater["update"] = (dt, time, boat, camera, submerged) => {
		const under = submerged > 0.02;
		silt.visible = under;
		bubbles.visible = under;

		// Bubbles are let go whether or not anyone is looking, so a dive
		// finds the water behind the boat already full of them.
		const speed = Math.abs(boat.speed);
		const share = lite ? 0.5 : 1;
		const backX = Math.sin(boat.heading);
		const backZ = Math.cos(boat.heading);
		if (speed > 0.3 || Math.abs(boat.throttle) > 0.1) {
			propOwed += (26 + speed * 13) * share * dt;
			while (propOwed >= 1) {
				propOwed--;
				const r = 0.2 * Math.sqrt(rand());
				const a = rand() * Math.PI * 2;
				// Thrown a little way astern of the blades.
				const back = 4.3 + rand() * 0.9;
				release(
					boat.position.x + backX * back + backZ * Math.cos(a) * r,
					boat.position.y - 0.72 + Math.sin(a) * r,
					boat.position.z + backZ * back - backX * Math.cos(a) * r,
					time
				);
			}
		}
		if (speed > 2.5) {
			// The curtain of fine bubbles the hull drags under at its quarters.
			hullOwed += speed * 6 * share * dt;
			while (hullOwed >= 1) {
				hullOwed--;
				const side = (rand() < 0.5 ? -1 : 1) * (0.55 + rand() * 0.5);
				const back = 2.6 + rand() * 1.6;
				release(
					boat.position.x + backX * back + backZ * side,
					boat.position.y - 0.18 - rand() * 0.3,
					boat.position.z + backZ * back - backX * side,
					time
				);
			}
		}
		if (bubblesDirty && under) {
			bubbleOrigin.needsUpdate = true;
			bubbleBorn.needsUpdate = true;
			bubblesDirty = false;
		}

		// Fish are steered only while there is a chance of seeing them: with
		// the lens under water, or close above the boat they keep near.
		if (under || camera.distanceToSquared(boat.position) < 60 * 60) swim(dt, time, boat);
	};

	return {
		update,
		dispose: () => {
			scene.remove(silt, bubbles, fishMesh, posts, ...finds);
			siltGeometry.dispose();
			siltMaterial.dispose();
			bubbleGeometry.dispose();
			bubbleMaterial.dispose();
			fishMesh.geometry.dispose();
			fishMaterial.dispose();
			fishMesh.dispose();
			rowboatGeometry.dispose();
			postGeometry.dispose();
			posts.dispose();
			woodMaterial.dispose();
		},
	};
};
