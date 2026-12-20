import { float, mix, positionWorld, smoothstep, uniform, vec3 } from "three/tsl";
import {
	Box3,
	DataTexture,
	EquirectangularReflectionMapping,
	FloatType,
	Group,
	LinearFilter,
	LinearSRGBColorSpace,
	type Mesh,
	type MeshStandardMaterial,
	MeshStandardNodeMaterial,
	type Object3D,
	RGBAFormat,
	type Scene,
	type Texture,
	Vector2,
	Vector3,
	type WebGPURenderer,
} from "three/webgpu";
import { createBoatLights } from "./boat-lights";
import type { LightSettings } from "./presets";
import type { Ripples } from "./ripples";
import type { Atmosphere } from "./sky";
import { createSpray } from "./spray";
import { shoreDistance } from "./terrain";
import type { FloatUniform } from "./types";
import { HULL_STEM, hullDraft, hullHalfBeam, type WakeSim } from "./wake-sim";

/*
 * The boat: a 27-foot sterndrive bowrider built by scripts/lake/build-boat.py,
 * a responsive planing-hull feel (squats and lifts its bow onto the plane,
 * banks into turns, rides chop). Its wake is not drawn here: the hull
 * presses on the simulated lake (wake-sim.ts) and sits in the water that
 * leaves, and the spray it throws is in spray.ts.
 */

const ENV_WIDTH = 128;
const ENV_HEIGHT = 64;

/**
 * A live equirectangular reflection map of the lake's surroundings, updated
 * whenever the lighting preset blends so gelcoat and chrome reflect golden
 * dusk, pale morning mist, or bright midday sky accurately.
 */
const createDynamicSurroundings = () => {
	const data = new Float32Array(ENV_WIDTH * ENV_HEIGHT * 4);
	const texture = new DataTexture(data, ENV_WIDTH, ENV_HEIGHT, RGBAFormat, FloatType);
	texture.mapping = EquirectangularReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;

	const mix3 = (a: number[], b: number[], t: number) => [
		a[0] + (b[0] - a[0]) * t,
		a[1] + (b[1] - a[1]) * t,
		a[2] + (b[2] - a[2]) * t,
	];
	const ease = (a: number, b: number, x: number) => {
		const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
		return t * t * (3 - 2 * t);
	};

	const paint = (s?: LightSettings) => {
		const zenith = s
			? [s.skyColor[0] * 0.52, s.skyColor[1] * 0.65, s.skyColor[2] * 0.92]
			: [0.3, 0.46, 0.8];
		const horizon = s
			? [
					s.fogColor[0] * 1.18 + s.sunColor[0] * 0.22,
					s.fogColor[1] * 1.18 + s.sunColor[1] * 0.2,
					s.fogColor[2] * 1.15 + s.sunColor[2] * 0.16,
				]
			: [1.15, 1.12, 1.0];
		const trees = s
			? [s.groundColor[0] * 0.22, s.groundColor[1] * 0.34, s.groundColor[2] * 0.24]
			: [0.03, 0.07, 0.035];
		const water = s
			? [s.fogColor[0] * 0.08, s.fogColor[1] * 0.14, s.fogColor[2] * 0.11]
			: [0.05, 0.1, 0.09];
		const sunAz = ((s?.azimuth ?? 18) * Math.PI) / 180;

		for (let y = 0; y < ENV_HEIGHT; y++) {
			const elevation = ((y + 0.5) / ENV_HEIGHT - 0.5) * Math.PI;
			for (let x = 0; x < ENV_WIDTH; x++) {
				const around = (x / ENV_WIDTH) * Math.PI * 2;
				let colour: number[];
				if (elevation > 0.14) {
					colour = mix3(horizon, zenith, ease(0.14, 1.1, elevation));
				} else if (elevation > 0) {
					const ridge = 0.07 + 0.05 * Math.sin(around * 3) + 0.02 * Math.sin(around * 11);
					colour = elevation < ridge ? trees : horizon;
				} else {
					colour = mix3(mix3(water, horizon, 0.32), water, ease(0, -0.5, elevation));
				}
				// Warm sunward glow along the horizon
				const sunAlign =
					Math.max(0, Math.cos(around - sunAz)) ** 6 * Math.exp(-Math.abs(elevation) * 4);
				if (s && sunAlign > 0.005) {
					colour[0] += s.sunColor[0] * sunAlign * 0.75;
					colour[1] += s.sunColor[1] * sunAlign * 0.7;
					colour[2] += s.sunColor[2] * sunAlign * 0.55;
				}
				const i = (y * ENV_WIDTH + x) * 4;
				data[i] = colour[0];
				data[i + 1] = colour[1];
				data[i + 2] = colour[2];
				data[i + 3] = 1;
			}
		}
		texture.needsUpdate = true;
	};

	paint();
	return { texture, paint };
};

export interface Boat {
	/** Where the boat is, for a camera to follow. Updated in place. */
	position: Vector3;
	/** Radians about the vertical axis; 0 faces down the lake (-z). */
	readonly heading: number;
	/** Metres per second, negative in reverse. */
	readonly speed: number;
	/**
	 * Take the helm, or hand it back: the boat then takes itself home, turns
	 * round off its mooring and backs into it. `held` is a key already down
	 * when the helm was taken (the W that started the drive).
	 */
	setDriving: (on: boolean, held?: string) => void;
	/** The boat is taking itself home. */
	readonly autopilot: boolean;
	/** Throttle and helm from a touch pad, each -1 to 1; adds to the keys. */
	setInput: (throttle: number, helm: number) => void;
	/** Drift and boost from touch buttons; adds to Space and Shift. */
	setAssist: (drift: boolean, boost: boolean) => void;
	/** Parked at a hotspot: the helm is ignored and the boat settles to a stop. */
	setHold: (on: boolean) => void;
	/** Thicken the water so the boat is easier to park (0 = open water). */
	setDrag: (amount: number) => void;
	/** Evening lights: underwater, courtesy and navigation. */
	setLights: (on: boolean) => void;
	readonly lights: boolean;
	/** Fill (or pump out) the ballast tanks: the boat sits deep and throws a surf wake. */
	setBallast: (on: boolean) => void;
	/** Whether the tanks are filling (or full), as last asked. */
	readonly ballast: boolean;
	/** 0..1: how full the tanks are. */
	readonly ballastLevel: number;
	/** 0..1: how hard the boat is sliding through a tightened turn. */
	readonly drift: number;
	/** 0..1: how hard the boost is pushing. */
	readonly boost: number;
	/** 0..1: boost left in the tank. */
	readonly boostReserve: number;
	/** -1..1: where the throttle is, for the engine note. */
	readonly throttle: number;
	/** Sync the boat's reflection map to the current lighting preset. */
	syncLight: (settings: LightSettings) => void;
	update: (dt: number, time: number) => void;
	/** Move the spray on; after `update`, once a frame. */
	simulate: (renderer: WebGPURenderer, dt: number) => void;
	dispose: () => void;
}

const TOP_SPEED = 13.5;
/** Height of the propeller shaft in the model, below the waterline. */
const SHAFT_HEIGHT = -0.7;
const REVERSE_SPEED = 3.2;
/** Boost: this much more top speed, for this many seconds from a full tank. */
const BOOST_GAIN = 0.5;
const BOOST_SECONDS = 3.4;
const BOOST_REFILL_SECONDS = 6.5;
/** Drift: this much more turn for this much less speed. */
const DRIFT_TURN = 0.85;
const DRIFT_SLOW = 0.16;
/** Keep the hull this far from the bank; the bed shelves up to it. */
const SHALLOWS = -3.2;
/** Water the ballast tanks hold, cubic metres, and how much more of it sits aft. */
const BALLAST_VOLUME = 2.2;
const BALLAST_AFT = 0.9;
/** Seconds for the ballast pumps to fill the tanks, and to empty them. */
const BALLAST_FILL = 7;
const BALLAST_DRAIN = 9;

// Lying a little off the bank, bow toward open water.
const MOORING = { x: -5.5, z: -7, heading: -0.3 };

/** What the boat floats on: the water's own surface, sampled on the CPU. */
export interface WaterSurface {
	heightAt: (x: number, z: number, time: number) => number;
	windAt: (x: number, z: number, time: number) => number;
}

/**
 * Points on the hull where buoyancy is sampled, as (metres forward of
 * amidships, metres to starboard, share of the hull's displacement). The
 * forward points carry less: the bow is fine, the stern is full.
 */
/**
 * Where the wake simulation is read under the hull: along the keel (metres
 * forward of amidships), either side of it, and just outside the hull's
 * sides fore and aft (for the waterline the paint shows).
 */
const KEEL_PROBES = [3, 2, 1, 0, -1, -2, -3];
const SIDE_PROBES: Array<[number, number]> = [
	[0.5, 0.65],
	[0.5, -0.65],
	[-2, 0.65],
	[-2, -0.65],
];
const LEVEL_PROBES: Array<[number, number]> = [
	[2.2, hullHalfBeam(2.2) + 0.45],
	[2.2, -hullHalfBeam(2.2) - 0.45],
	[-2.6, hullHalfBeam(-2.6) + 0.45],
	[-2.6, -hullHalfBeam(-2.6) - 0.45],
];
/**
 * The still hull's draught as the simulation's grid holds it: averaged over
 * about a cell, which matters at the bow, where the hull is narrower than one.
 */
const settled = (a: number, s: number, cell: number) => {
	let sum = 0;
	for (let j = -2; j <= 2; j++) {
		for (let i = -2; i <= 2; i++) sum += hullDraft(a + i * 0.3 * cell, s + j * 0.3 * cell);
	}
	return sum / 25;
};
const smoothstepNumber = (lo: number, hi: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
	return t * t * (3 - 2 * t);
};

const PROBES: Array<[number, number, number]> = [
	[3.1, 0, 0.6],
	[1.9, -0.8, 0.8],
	[1.9, 0.8, 0.8],
	[0.2, -1.1, 1],
	[0.2, 1.1, 1],
	[-1.9, -1.15, 1.1],
	[-1.9, 1.15, 1.1],
	[-3.3, -0.9, 0.9],
	[-3.3, 0.9, 0.9],
];

/**
 * Natural frequency (rad/s) and damping ratio of each motion, at rest and
 * planing. A 27-foot hull heaves with a period of about two seconds, pitches
 * a little quicker, and rolls slowly and lightly damped, which is why a
 * moored boat keeps rocking long after the wave that started it.
 */
const HEAVE = { omega: 3.3, rest: 0.32, planing: 0.7 };
const PITCH = { omega: 2.9, rest: 0.26, planing: 0.65 };
const ROLL = { omega: 2.05, rest: 0.11, planing: 0.45 };

export const createBoat = (
	scene: Scene,
	model: Group,
	ripples: Ripples,
	atmosphere: Atmosphere,
	timeNode: FloatUniform,
	noiseTexture: Texture,
	surface: WaterSurface,
	wake?: WakeSim,
	/** How many drops of spray the hull can have in the air at once. */
	sprayDrops = 1500
): Boat => {
	const surroundings = createDynamicSurroundings();

	// The waterline as a tilted plane under the hull: the height of the
	// water at the boat and its slope in x and z, from the buoyancy probes.
	const waterline = uniform(new Vector3(0, 0, 0));
	const waterAt = uniform(new Vector2(0, 0));
	const wetReach = uniform(0.16);
	const levelHere = waterline.x
		.add(positionWorld.x.sub(waterAt.x).mul(waterline.y))
		.add(positionWorld.z.sub(waterAt.y).mul(waterline.z));
	const aboveWater = positionWorld.y.sub(levelHere);
	// Wet and glossy for a hand's width above the water (more at speed, where
	// spray reaches higher), a faint scum line right at it, and a film of
	// green below.
	const wet = smoothstep(wetReach, 0.0, aboveWater).mul(smoothstep(-0.04, 0.0, aboveWater));
	const scum = smoothstep(0.035, 0.012, aboveWater).mul(smoothstep(-0.01, 0.008, aboveWater));
	const sunk = smoothstep(0.0, -0.06, aboveWater);
	// Below the waterline the hull is in its own shade and seen through
	// green water. Kept bright, the white bottom showed through the thin
	// water beside the hull as a pale ghost of the boat while it ran.
	const shaded = smoothstep(-0.02, -0.3, aboveWater);

	// Node versions of the model's materials (the renderer would make these
	// itself, the same way), so the hull can carry the wet band. Painted
	// surfaces take only a little of the reflection map: it lights them
	// diffusely on top of the sky light, which washed the white out.
	const HULL_PAINT = new Set(["gelcoat-white", "hull-black", "hull-stripe"]);
	const converted = new Map<MeshStandardMaterial, MeshStandardNodeMaterial>();
	const materials = new Set<MeshStandardNodeMaterial>();
	const submerged = new Map<MeshStandardNodeMaterial, MeshStandardNodeMaterial>();
	const sunkBox = new Box3();
	model.updateMatrixWorld(true);
	model.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		// The stern light's pole is thinner than a shadow texel: its shadow
		// came and went on the sun pad as the boat moved.
		mesh.castShadow = !mesh.name.startsWith("stern-light");
		mesh.receiveShadow = true;
		const source = mesh.material as MeshStandardMaterial;
		let material = converted.get(source);
		if (!material) {
			const made = new MeshStandardNodeMaterial();
			for (const key in source) {
				(made as unknown as Record<string, unknown>)[key] = (
					source as unknown as Record<string, unknown>
				)[key];
			}
			made.envMap = surroundings.texture;
			if (HULL_PAINT.has(source.name) && !source.map) {
				const base = uniform(source.color.clone());
				made.colorNode = base
					.mul(float(1).sub(wet.mul(0.22)))
					.mul(mix(vec3(1), vec3(0.62, 0.66, 0.5), scum.mul(0.55)))
					.mul(mix(vec3(1), vec3(0.8, 0.9, 0.78), sunk))
					.mul(mix(vec3(1), vec3(0.3, 0.42, 0.34), shaded.mul(0.85)));
				made.roughnessNode = mix(float(source.roughness), float(0.05), wet);
			}
			converted.set(source, made);
			material = made;
		}
		// Parts that live under the water (the drive leg and propellers) have
		// no sky to mirror: full-strength chrome there glowed through the
		// surface. They get their own copy that takes almost none.
		if (sunkBox.setFromObject(mesh).max.y < 0.02) {
			let dim = submerged.get(material);
			if (!dim) {
				dim = material.clone();
				dim.userData.submerged = true;
				submerged.set(material, dim);
			}
			material = dim;
		}
		mesh.material = material;
		materials.add(material);
	});

	const propellers = ["prop-front", "prop-rear"].map((prefix) => {
		const pivot = new Group();
		pivot.position.set(0, SHAFT_HEIGHT, 0);
		const parts: Object3D[] = [];
		model.traverse((object) => {
			if (object.name.startsWith(prefix)) parts.push(object);
		});
		for (const part of parts) {
			pivot.add(part);
			part.position.y -= SHAFT_HEIGHT;
		}
		model.add(pivot);
		return pivot;
	});

	// ── Steering: the wheel turns on its column, and the whole drive leg
	// (gimbal, trim rams, leg and both propellers) swings about the
	// vertical through the gimbal, as a sterndrive steers. ──
	model.updateMatrixWorld(true);
	const centreOf = (names: (name: string) => boolean) => {
		const box = new Box3();
		model.traverse((object) => {
			if ((object as Mesh).isMesh && names(object.name)) box.expandByObject(object);
		});
		return box.isEmpty() ? null : model.worldToLocal(box.getCenter(new Vector3()));
	};
	const pivotFor = (names: (name: string) => boolean, at: Vector3, extra: Object3D[] = []) => {
		const pivot = new Group();
		pivot.position.copy(at);
		model.add(pivot);
		model.updateMatrixWorld(true);
		const parts: Object3D[] = [...extra];
		model.traverse((object) => {
			if (object.parent === model && object !== pivot && names(object.name)) parts.push(object);
		});
		for (const part of parts) pivot.attach(part);
		return pivot;
	};
	const isWheel = (name: string) => name.startsWith("wheel-") && name !== "wheel-column";
	const wheelCentre = centreOf((name) => name === "wheel-rim");
	const wheel = wheelCentre ? pivotFor(isWheel, wheelCentre) : null;
	// The wheel is tilted 66° back from flat in the model (build-boat's
	// WHEEL_TILT): its axis points up and aft, toward the driver.
	const WHEEL_AXIS = new Vector3(0, Math.cos((66 * Math.PI) / 180), Math.sin((66 * Math.PI) / 180));
	const isDrive = (name: string) =>
		name.startsWith("drive-") || name.startsWith("trim-ram") || name === "prop-cone";
	const gimbal = centreOf((name) => name === "drive-gimbal");
	const drive = gimbal ? pivotFor(isDrive, new Vector3(gimbal.x, 0, gimbal.z), propellers) : null;

	model.rotation.order = "YXZ";
	scene.add(model);
	const lights = createBoatLights(scene, model, timeNode, noiseTexture);

	const position = new Vector3(MOORING.x, 0, MOORING.z);
	let heading = MOORING.heading;
	let speed = 0;
	let steer = 0;
	let driving = false;
	let hold = false;
	let parkDrag = 0;
	let ballastOn = false;
	let ballast = 0;
	let throttleNow = 0;
	let driftAmount = 0;
	/** 0..1: how hard over Space has put the helm (for the wheel and drive leg). */
	let hardHelm = 0;
	let boostAmount = 0;
	let boostReserve = 1;
	let boostSpent = false;

	// ── Floating: each motion is a damped spring toward the attitude the
	// water under the hull asks for ──
	const buoy = {
		heave: 0,
		heaveV: 0,
		pitch: 0,
		pitchV: 0,
		roll: 0,
		rollV: 0,
	};
	// Idle drift: where the boat came to rest, and how it wanders round it.
	let restX = position.x;
	let restZ = position.z;
	let resting = true;
	let driftVX = 0;
	let driftVZ = 0;
	let yawV = 0;
	let sinceBob = 0;
	// How rough the wake under the bow is (metres, smoothed), and the last
	// wake-only attitude, for the jolt of running onto a crest.
	let wakeRough = 0;
	let wakeSeed = 7;
	const wakeNoise = () => {
		wakeSeed = (wakeSeed * 16807) % 2147483647;
		return wakeSeed / 1073741823.5 - 1;
	};

	// ── Autopilot: home to the mooring ──
	// Out to a point off the mooring, round to face open water, then astern
	// into the berth. Whiskers ahead steer it clear of the banks.
	type Leg = "home" | "turn" | "astern";
	let leg: Leg | null = null;
	let stuckFor = 0;
	let backingOff = 0;
	const homeFx = -Math.sin(MOORING.heading);
	const homeFz = -Math.cos(MOORING.heading);
	const OFFING = 20;
	const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
	const pilot = (dt: number): [number, number] => {
		const fx = -Math.sin(heading);
		const fz = -Math.cos(heading);
		if (leg === "home") {
			const tx = MOORING.x + homeFx * OFFING;
			const tz = MOORING.z + homeFz * OFFING;
			const dx = tx - position.x;
			const dz = tz - position.z;
			const distance = Math.hypot(dx, dz);
			if (distance < 6) leg = "turn";
			// Off a bank it has run into: back out and try again.
			if (backingOff > 0) {
				backingOff -= dt;
				return [-0.6, 0];
			}
			stuckFor = Math.abs(speed) < 0.6 ? stuckFor + dt : 0;
			if (stuckFor > 2.5) {
				stuckFor = 0;
				backingOff = 2;
			}
			// Forward travel is along heading + pi (see fx, fz).
			let error = wrap(Math.atan2(dx, dz) - (heading + Math.PI));
			// Whiskers: where the water ahead runs shallow, turn toward the
			// deeper side.
			const probe = (angle: number) => {
				const a = heading + Math.PI + angle;
				return shoreDistance(position.x + Math.sin(a) * 14, position.z + Math.cos(a) * 14);
			};
			if (probe(0) > -10) error += probe(0.55) < probe(-0.55) ? 0.9 : -0.9;
			const throttle =
				Math.min(0.85, Math.max(0.3, distance / 35)) * (1 - Math.min(0.5, Math.abs(error) / 3));
			return [throttle, Math.max(-1, Math.min(1, error * 2))];
		}
		if (leg === "turn") {
			// Come round, slowly, to face open water.
			const error = wrap(MOORING.heading - heading);
			if (Math.abs(error) < 0.12) leg = "astern";
			return [0.22, Math.sign(error)];
		}
		// Astern: the stern travels along the heading itself. Far out it aims
		// its stern at the berth; close in it straightens to lie as moored.
		const dx = MOORING.x - position.x;
		const dz = MOORING.z - position.z;
		const distance = Math.hypot(dx, dz);
		const past = dx * fx + dz * fz > 0.3;
		// Held off by the shallows short of the spot: that will do.
		stuckFor = Math.abs(speed) < 0.15 ? stuckFor + dt : 0;
		if ((distance < 0.45 || past || stuckFor > 4) && Math.abs(speed) < 0.3) {
			leg = null;
			return [0, 0];
		}
		const straighten = Math.min(1, Math.max(0, (9 - distance) / 7));
		const aimAt = wrap(Math.atan2(dx, dz) - heading);
		const lieAs = wrap(MOORING.heading - heading);
		const error = aimAt * (1 - straighten) + lieAs * straighten;
		// Ease in: astern at walking pace, slowing to nothing at the berth,
		// and a touch ahead to brake if it is running on.
		const want = past ? 0 : -Math.min(2.6, 0.4 + distance * 0.45);
		const throttle = Math.max(-1, Math.min(0.6, (want - speed) * 0.9));
		return [throttle, Math.max(-1, Math.min(1, -error * 2.2))];
	};

	// ── Input ──
	let padThrottle = 0;
	let padHelm = 0;
	let padDrift = false;
	let padBoost = false;
	const keys = new Set<string>();
	const DRIVE_KEYS = new Set([
		"w",
		"a",
		"s",
		"d",
		"arrowup",
		"arrowdown",
		"arrowleft",
		"arrowright",
		" ",
		"shift",
	]);
	const onKeyDown = (e: KeyboardEvent) => {
		const key = e.key.toLowerCase();
		if (!driving || !DRIVE_KEYS.has(key) || e.metaKey || e.ctrlKey || e.altKey) return;
		const target = e.target as HTMLElement | null;
		if (target?.closest("input, textarea, select, [contenteditable]")) return;
		// Space on a focused button or link still presses it, as it should.
		if (key === " " && target?.closest("button, a, summary, dialog")) return;
		keys.add(key);
		e.preventDefault();
	};
	const onKeyUp = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
	const onBlur = () => keys.clear();
	window.addEventListener("keydown", onKeyDown);
	window.addEventListener("keyup", onKeyUp);
	window.addEventListener("blur", onBlur);
	const held = (...names: string[]) => names.some((name) => keys.has(name));

	const spray = createSpray(scene, atmosphere, sprayDrops);
	/** The wake's lift under the hull, as read back from the simulation. */
	const afloat = { heave: 0, pitch: 0, roll: 0, bow: 0, bowSmooth: 0 };

	const update = (dt: number, time: number) => {
		// Reflections follow daylight intensity.
		const light = atmosphere.ambient.value * 0.42 + atmosphere.sunRadiance.value.g * 0.04;
		for (const material of materials) {
			const share = material.userData.submerged ? 0.12 : material.metalness > 0.5 ? 1 : 0.35;
			material.envMapIntensity = light * share;
		}

		// Throttle and helm.
		let throttle = 0;
		let helm = 0;
		if (driving) {
			if (held("w", "arrowup")) throttle += 1;
			if (held("s", "arrowdown")) throttle -= 1;
			if (held("a", "arrowleft")) helm += 1;
			if (held("d", "arrowright")) helm -= 1;
			throttle = Math.max(-1, Math.min(1, throttle + padThrottle));
			helm = Math.max(-1, Math.min(1, helm + padHelm));
		}
		const helming = driving && !hold;
		if (!helming) {
			throttle = 0;
			helm = 0;
		}
		if (!driving && leg) [throttle, helm] = pilot(dt);
		throttleNow = throttle;

		// Space tightens a turn at the cost of a little speed.
		const wantsDrift = helming && (keys.has(" ") || padDrift) && Math.abs(helm) > 0.1 && speed > 2;
		driftAmount += ((wantsDrift ? 1 : 0) - driftAmount) * (1 - Math.exp(-dt * 5));
		if (driftAmount < 0.001) driftAmount = 0;

		// Shift spends the boost tank; an emptied tank must part-refill first.
		const wantsBoost =
			helming && (keys.has("shift") || padBoost) && throttle > 0 && boostReserve > 0 && !boostSpent;
		if (wantsBoost) {
			boostReserve = Math.max(0, boostReserve - dt / BOOST_SECONDS);
			if (boostReserve === 0) boostSpent = true;
		} else {
			boostReserve = Math.min(1, boostReserve + dt / BOOST_REFILL_SECONDS);
			if (boostReserve > 0.3) boostSpent = false;
		}
		boostAmount += ((wantsBoost ? 1 : 0) - boostAmount) * (1 - Math.exp(-dt * 4.5));
		if (boostAmount < 0.001) boostAmount = 0;

		// The pumps fill the tanks over several seconds, and empty them slower.
		ballast = ballastOn
			? Math.min(1, ballast + dt / BALLAST_FILL)
			: Math.max(0, ballast - dt / BALLAST_DRAIN);
		const heavy = ballast * ballast * (3 - 2 * ballast);
		// Eased, so the hull settles into the water rather than sinking at a steady rate.

		// A heavy boat is slower to get going and a little slower flat out.
		const top =
			TOP_SPEED *
			(1 + BOOST_GAIN * boostAmount) *
			(1 - DRIFT_SLOW * driftAmount) *
			(1 - 0.12 * heavy);
		const target = throttle > 0 ? top * throttle : REVERSE_SPEED * throttle;
		const response = (throttle !== 0 ? 0.58 + boostAmount * 1.3 : 0.32) * (1 - 0.3 * heavy);
		speed += (target - speed) * (1 - Math.exp(-dt * response));
		// Scrubbing speed in a drift, and the thick water over a hotspot.
		const scrub = driftAmount * 0.3 + (hold ? 2.4 : throttle > 0 ? 0 : parkDrag * 1.5);
		if (scrub > 0) speed *= Math.exp(-dt * scrub);
		if (Math.abs(speed) < 0.02 && throttle === 0) speed = 0;
		steer += (helm - steer) * (1 - Math.exp(-dt * (3.2 + driftAmount * 2.2)));

		const bite = Math.min(1, Math.abs(speed) / 3.5);
		heading += steer * 0.72 * (1 + DRIFT_TURN * driftAmount) * bite * Math.sign(speed || 1) * dt;
		const fx = -Math.sin(heading);
		const fz = -Math.cos(heading);
		const nx = position.x + fx * speed * dt;
		const nz = position.z + fz * speed * dt;
		const reach = speed >= 0 ? 4.4 : -4.6;
		if (shoreDistance(nx + fx * reach, nz + fz * reach) > SHALLOWS) {
			speed *= Math.exp(-dt * 6);
		} else {
			position.x = nx;
			position.z = nz;
		}

		// Keep the sliding compute ripple grid centered ahead/around the boat while driving!
		if (driving) {
			ripples.setCenter(position.x + fx * 3, position.z + fz * 3);
		}

		// ── Idle drift: a boat left alone never sits still. The wind pushes it
		// off its spot and swings its bow; a soft pull (its line, or simply
		// the hull's grip on the water) brings it back. ──
		const pace = Math.min(1, Math.abs(speed) / TOP_SPEED);
		const wind = surface.windAt(position.x, position.z, time);
		const idle = throttle === 0 && Math.abs(speed) < 0.4;
		if (!idle) {
			resting = false;
		} else if (!resting) {
			resting = true;
			restX = position.x;
			restZ = position.z;
		}
		if (resting && dt > 0) {
			// The wind veers slowly; its push comes in gusts.
			const windAngle = 0.62 + Math.sin(time * 0.021) * 0.5 + Math.sin(time * 0.057 + 2) * 0.2;
			const push = 0.018 * wind * (0.6 + 0.4 * Math.sin(time * 0.13 + 1.1));
			const ax = Math.cos(windAngle) * push - (position.x - restX) * 0.012 - driftVX * 0.35;
			const az = Math.sin(windAngle) * push - (position.z - restZ) * 0.012 - driftVZ * 0.35;
			driftVX += ax * dt;
			driftVZ += az * dt;
			const nx = position.x + driftVX * dt;
			const nz = position.z + driftVZ * dt;
			if (shoreDistance(nx, nz) < SHALLOWS) {
				position.x = nx;
				position.z = nz;
			} else {
				driftVX = 0;
				driftVZ = 0;
			}
			// A drifting hull settles beam-on to the wind: it swings toward
			// lying across it, overshoots, and swings back. (The bow points
			// along (-sin h, -cos h); the turn that zeroes its share of the
			// wind's direction is -sin 2(h + wind).)
			const beamOn = -0.5 * Math.sin(2 * (heading + windAngle));
			yawV += (beamOn * 0.0035 * wind + Math.sin(time * 0.37) * 0.0012 - yawV * 0.3) * dt * 6;
			heading += yawV * dt;
		} else {
			driftVX = 0;
			driftVZ = 0;
			yawV = 0;
		}

		// ── Floating ──
		// The water's height under each probe, plus the boat's own wake where
		// it crosses it, sets the attitude the hull is pulled toward.
		const rx = -fz;
		const rz = fx;
		let sum = 0;
		let weight = 0;
		let bowSum = 0;
		let bowW = 0;
		let sternSum = 0;
		let sternW = 0;
		let port = 0;
		let starboard = 0;
		for (const [along, side, share] of PROBES) {
			const px = position.x + fx * along + rx * side;
			const pz = position.z + fz * along + rz * side;
			const h = surface.heightAt(px, pz, time);
			sum += h * share;
			weight += share;
			if (along > 0.5) {
				bowSum += h * share;
				bowW += share;
			} else if (along < -0.5) {
				sternSum += h * share;
				sternW += share;
			}
			if (side < 0) port += h * share;
			else if (side > 0) starboard += h * share;
		}
		const sideW = (weight - PROBES[0][2]) / 2;
		const waterHeave = sum / weight;
		// Planing lifts the hull onto its own pressure wave: it rides over
		// the short chop rather than following it.
		const follow = 1 - pace * 0.55;
		const waterPitch = Math.atan2(bowSum / bowW - sternSum / sternW, 5.1) * follow;
		const waterRoll = Math.atan2(starboard / sideW - port / sideW, 2.2) * follow;
		// ── The boat's own weight in the water ──
		// The hull presses on the simulated lake (wake-sim.ts), and sits in
		// the hollow that makes: where the water under the bottom stands
		// above where the still hull's bottom would be, the hull is lifted,
		// and where it has fallen away the hull follows it down. Sinkage under
		// ballast, the squat and bow-up climb over the hump, the stern deep
		// in its own trough at surf speed and the rise onto the plane all
		// come from that, as they do on the lake.
		// On the plane the bottom is wet only from about amidships aft.
		const planing = smoothstepNumber(0.45 + 0.2 * heavy, 1 + 0.25 * heavy, pace);
		const wetLength = HULL_STEM - (HULL_STEM - 0.9) * planing;
		if (wake) {
			const cell = wake.size / wake.cells;
			wake.setHull({
				x: position.x,
				z: position.z,
				heading,
				ballast: BALLAST_VOLUME * heavy,
				wet: wetLength,
				bias: BALLAST_AFT,
				lean: -steer * bite * pace * 0.35,
				speed,
				wash: Math.min(1, Math.abs(speed) / 4) * (throttle !== 0 ? 1 : 0.55),
			});
			let w = 0;
			let wa = 0;
			let we = 0;
			let waa = 0;
			let wae = 0;
			for (let i = 0; i < KEEL_PROBES.length; i++) {
				const a = KEEL_PROBES[i];
				wake.setProbe(i, position.x + fx * a, position.z + fz * a);
				// Only the wet part of the bottom is held by the water.
				const share = smoothstepNumber(wetLength + 0.6, wetLength - 0.6, a);
				const e = wake.probe(i) + settled(a, 0, cell);
				w += share;
				wa += share * a;
				we += share * e;
				waa += share * a * a;
				wae += share * a * e;
				if (i === 0) afloat.bow = wake.probe(i);
			}
			const spread = w * waa - wa * wa;
			const slope = spread > 1e-6 ? (w * wae - wa * we) / spread : 0;
			// The hull turns about amidships: the fit's height there.
			// A weight spread over a flat patch is only an outline of a planing
			// V bottom, which stays partly buried where the patch would skim:
			// taken whole, the hull rose twice as far onto the plane as a boat
			// this size does (about 0.2 m).
			const lift = (we - slope * wa) / w;
			afloat.heave = lift > 0 ? lift * 0.5 : lift;
			afloat.pitch = Math.atan(slope);
			let roll = 0;
			for (let i = 0; i < SIDE_PROBES.length; i++) {
				const [a, s] = SIDE_PROBES[i];
				const at = KEEL_PROBES.length + i;
				wake.setProbe(at, position.x + fx * a + rx * s, position.z + fz * a + rz * s);
				roll += (wake.probe(at) + settled(a, s, cell)) * Math.sign(s);
			}
			afloat.roll = Math.atan2(roll / (SIDE_PROBES.length / 2), SIDE_PROBES[0][1] * 2);
			for (let i = 0; i < LEVEL_PROBES.length; i++) {
				const [a, s] = LEVEL_PROBES[i];
				wake.setProbe(
					KEEL_PROBES.length + SIDE_PROBES.length + i,
					position.x + fx * a + rx * s,
					position.z + fz * a + rz * s
				);
			}
		}
		// The waterline the hull paint sees: true water, not the boat's own
		// attitude, so the band slides up and down the hull as it rocks. The
		// wake counts: the bow's wave and the trough at the stern.
		{
			const level = (i: number) =>
				wake ? wake.probe(KEEL_PROBES.length + SIDE_PROBES.length + i) : 0;
			const bowLevel = (level(0) + level(1)) / 2;
			const sternLevel = (level(2) + level(3)) / 2;
			const run = LEVEL_PROBES[0][0] - LEVEL_PROBES[2][0];
			const along = (bowSum / bowW - sternSum / sternW) / 5.1 + (bowLevel - sternLevel) / run;
			const acrossSlope = (starboard / sideW - port / sideW) / 2.2;
			const middle =
				(bowLevel + sternLevel) / 2 -
				((LEVEL_PROBES[0][0] + LEVEL_PROBES[2][0]) / 2) * ((bowLevel - sternLevel) / run);
			waterline.value.set(
				waterHeave + middle,
				fx * along + rx * acrossSlope,
				fz * along + rz * acrossSlope
			);
			waterAt.value.set(position.x, position.z);
			wetReach.value = 0.16 + pace * 0.25;
			spray.update({
				x: position.x,
				z: position.z,
				heading,
				speed,
				wet: wetLength,
				strength: smoothstepNumber(1.6, 6.5, Math.abs(speed)) * (1 + 0.3 * heavy),
				bowLevel: waterHeave + bowLevel,
				sternLevel: waterHeave + sternLevel,
			});
		}

		// Running onto a wave the hull did not make (its own wake, crossed):
		// a planing hull is over it quicker than the springs answer, so it
		// also knocks the boat about, harder the faster it is hit.
		afloat.bowSmooth += (afloat.bow - afloat.bowSmooth) * (1 - Math.exp(-dt * 1.5));
		wakeRough += (Math.abs(afloat.bow - afloat.bowSmooth) - wakeRough) * (1 - Math.exp(-dt * 6));
		if (wakeRough < 1e-4) wakeRough = 0;
		const targetHeave = waterHeave * follow + afloat.heave;
		const targetPitch = waterPitch + afloat.pitch;
		const targetRoll = waterRoll + afloat.roll + steer * bite * pace * (0.2 + driftAmount * 0.13);

		// Integrate in short steps so a slow frame cannot destabilise the springs.
		const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
		const h = dt / steps;
		const spring = (
			x: number,
			v: number,
			target: number,
			m: { omega: number; rest: number; planing: number }
		) => {
			const zeta = m.rest + (m.planing - m.rest) * pace;
			const a = m.omega * m.omega * (target - x) - 2 * zeta * m.omega * v;
			const nv = v + a * h;
			return [x + nv * h, nv];
		};
		const lastHeave = buoy.heave;
		if (wakeRough > 0 && dt > 0) {
			// Kicks to the motions' speeds, so the hull answers in its own
			// time: a lurch and a roll that ring on after the crest has gone.
			const hit =
				Math.min(0.08, wakeRough * 3.2) * (0.15 + pace * 1.85) * Math.sqrt(Math.min(dt, 0.05));
			buoy.rollV += wakeNoise() * hit * 4;
			buoy.pitchV += wakeNoise() * hit * 2.4;
			buoy.heaveV += wakeNoise() * hit * 5;
		}
		for (let i = 0; i < steps; i++) {
			[buoy.heave, buoy.heaveV] = spring(buoy.heave, buoy.heaveV, targetHeave, HEAVE);
			[buoy.pitch, buoy.pitchV] = spring(buoy.pitch, buoy.pitchV, targetPitch, PITCH);
			[buoy.roll, buoy.rollV] = spring(buoy.roll, buoy.rollV, targetRoll, ROLL);
		}
		// Hull slap at speed: a planing hull bangs across chop rather than
		// gliding, a short jolt the springs alone would smooth away.
		const slap = pace * pace * (Math.sin(time * 9.3) * 0.006 + Math.sin(time * 13.7 + 0.4) * 0.003);
		position.y = buoy.heave + slap;
		model.position.copy(position);
		model.rotation.set(buoy.pitch + slap * 0.6, heading, buoy.roll);

		// A bobbing hull sends out its own small rings, as in the reference.
		sinceBob += dt;
		const bob = Math.abs(buoy.heave - lastHeave) / Math.max(dt, 1e-3);
		if (pace < 0.2 && sinceBob > 0.32 && bob + Math.abs(buoy.rollV) * 0.6 > 0.015) {
			sinceBob = 0;
			const along = (Math.random() - 0.5) * 6.4;
			const side = (Math.random() < 0.5 ? -1 : 1) * (1.05 + Math.random() * 0.2);
			ripples.stamp(
				position.x + fx * along + rx * side,
				position.z + fz * along + rz * side,
				Math.min(0.016, 0.004 + bob * 0.09 + Math.abs(buoy.rollV) * 0.04),
				0.5
			);
		}

		lights.update(dt, position, heading);

		// The helm: about a turn and a half lock to lock, more when Space puts
		// it hard over. The drive leg follows it a few degrees each way, and
		// swings well over for a tightened turn.
		const hardOver = helming && (keys.has(" ") || padDrift) && Math.abs(helm) > 0.1;
		hardHelm += ((hardOver ? 1 : 0) - hardHelm) * (1 - Math.exp(-dt * 6));
		if (wheel) wheel.quaternion.setFromAxisAngle(WHEEL_AXIS, steer * (1.9 + 1.4 * hardHelm));
		if (drive) drive.rotation.y = steer * (0.17 + 0.32 * hardHelm);

		// Propellers
		const turn = (speed / TOP_SPEED) * 26 + (driving && speed >= 0 ? 2.5 : 0);
		if (turn !== 0) {
			propellers[0].rotation.z += turn * dt;
			propellers[1].rotation.z -= turn * dt;
		}
	};
	update(0, 0);

	return {
		position,
		get heading() {
			return heading;
		},
		get speed() {
			return speed;
		},
		get autopilot() {
			return leg !== null;
		},
		setDriving: (on, heldKey) => {
			driving = on;
			leg = on ? null : "home";
			stuckFor = 0;
			backingOff = 0;
			if (on && heldKey && DRIVE_KEYS.has(heldKey.toLowerCase())) keys.add(heldKey.toLowerCase());
			if (!on) {
				keys.clear();
				padThrottle = 0;
				padHelm = 0;
				padDrift = false;
				padBoost = false;
				hold = false;
				parkDrag = 0;
			}
		},
		setAssist: (drift, boost) => {
			padDrift = drift;
			padBoost = boost;
		},
		setHold: (on) => {
			hold = on;
			if (on) keys.clear();
		},
		setLights: (on) => lights.setOn(on),
		get lights() {
			return lights.on;
		},
		setBallast: (on) => {
			ballastOn = on;
		},
		get ballast() {
			return ballastOn;
		},
		get ballastLevel() {
			return ballast;
		},
		setDrag: (amount) => {
			parkDrag = amount;
		},
		get drift() {
			return driftAmount;
		},
		get boost() {
			return boostAmount;
		},
		get boostReserve() {
			return boostReserve;
		},
		get throttle() {
			return throttleNow;
		},
		setInput: (throttle, helm) => {
			padThrottle = throttle;
			padHelm = helm;
		},
		syncLight: (settings) => {
			surroundings.paint(settings);
		},
		update,
		simulate: (renderer, dt) => spray.step(renderer, dt),
		dispose: () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", onBlur);
			scene.remove(model);
			lights.dispose();
			spray.dispose();
			surroundings.texture.dispose();
			model.traverse((object) => {
				const mesh = object as Mesh;
				if (!mesh.isMesh) return;
				mesh.geometry.dispose();
				(mesh.material as MeshStandardMaterial).dispose();
			});
		},
	};
};
