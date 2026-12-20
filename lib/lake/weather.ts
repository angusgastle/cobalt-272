import {
	attribute,
	cameraPosition,
	exp,
	float,
	floor,
	fract,
	hash,
	mix,
	mod,
	positionWorld,
	smoothstep,
	uniform,
	vec2,
	vec3,
} from "three/tsl";
import {
	BackSide,
	BufferAttribute,
	BufferGeometry,
	DoubleSide,
	Mesh,
	MeshBasicNodeMaterial,
	NormalBlending,
	type Scene,
	SphereGeometry,
	type Vector3,
} from "three/webgpu";
import type { LightSettings, WeatherPreset } from "./presets";
import type { Atmosphere } from "./sky";
import type { FloatNode, FloatUniform, Vec2Node } from "./types";

/*
 * Weather over the lake: showers and thunderstorms.
 *
 * One number, `rain` (0 clear, 1 a downpour), drives everything: the sky
 * closing over and the light going flat and grey, streaks of rain round the
 * camera, rings spreading on the water, and the chop standing up in the
 * wind. A storm adds lightning, which the engine turns into a flash of
 * exposure and the audio turns into thunder a few seconds later.
 *
 * The rain is one mesh of quads, one per drop, that the vertex shader drops
 * through a box which travels with the camera, so it costs the same
 * wherever the camera goes. It carries no instanced attributes: they broke
 * the motion blur's velocities elsewhere in the lake.
 */

/** How much rain each preset brings, and whether it thunders. */
const RAIN: Record<WeatherPreset, number> = { clear: 0, showers: 0.55, storm: 1 };

/**
 * The storm's swell: long waves running before the wind, which the boat
 * rides (the CPU sums the same waves in heightAt) and the water shades.
 * Wavelength in metres, height in metres, and heading off the wind.
 */
const SWELL = [
	{ length: 19, height: 0.26, turn: 0, phase: 0 },
	{ length: 12.5, height: 0.15, turn: 0.42, phase: 1.7 },
	{ length: 8, height: 0.08, turn: -0.5, phase: 4.1 },
].map((w) => {
	const k = (2 * Math.PI) / w.length;
	const a = Math.atan2(0.35, 0.9) + w.turn;
	return { ...w, k, omega: Math.sqrt(9.81 * k), dx: Math.cos(a), dz: Math.sin(a) };
});

/** The rain box round the camera: its half-width and height, in metres. */
const BOX = 22;
const HEIGHT = 16;
const FALL = 8.5; // metres per second

export interface Weather {
	/** 0..1 rain falling now (eases toward the preset's). */
	readonly rain: number;
	/** 0..1 how stormy: rain that has thunder in it. */
	readonly storm: number;
	/** 0..1 lightning lighting up the sky this frame. */
	readonly flash: number;
	set: (preset: WeatherPreset) => void;
	/** Rings, swell and wind-driven chop on the water, as a slope. */
	slopeAt: (xz: Vec2Node) => Vec2Node;
	/** The storm swell's height at world (x, z) at `time`, matching slopeAt. */
	heightAt: (x: number, z: number, time: number) => number;
	/** The light preset as this weather shows it. */
	shade: (light: LightSettings) => LightSettings;
	/**
	 * Advance by dt seconds. Returns the distance (metres) of a lightning
	 * strike that began this frame, or null, so its thunder can follow.
	 */
	update: (dt: number, camera: Vector3) => number | null;
	/** True while the light still has to be re-applied (rain is changing or lightning is lit). */
	readonly changing: boolean;
	dispose: () => void;
}

export const createWeather = (
	scene: Scene,
	atmosphere: Atmosphere,
	time: FloatUniform,
	preset: WeatherPreset,
	dropCount: number
): Weather => {
	let target = RAIN[preset];
	let thunder = preset === "storm";
	let rain = target;
	let storm = thunder ? rain : 0;
	let flash = 0;
	let nextStrike = 4 + Math.random() * 6;
	/** The flickers of the current strike: when each starts and how bright. */
	let strike: Array<[number, number]> = [];
	let strikeAge = 0;

	const rainU = uniform(rain);
	const stormU = uniform(storm);
	const flashU = uniform(0);
	/** 0..1 how far the cloud deck has closed over. */
	const overcastU = uniform(0);
	const overcastOf = () => Math.min(1, rain * 1.1 + storm * 0.35);
	overcastU.value = overcastOf();

	// ── The cloud deck ─────────────────────────────────────
	// The sky dome's clouds are fair-weather cumulus however they are set,
	// so under rain a dome of low grey cloud closes in front of it: the
	// haze colour at the horizon, so the far hills melt into it, darkening
	// overhead, with slow-moving lighter and darker masses.
	const deckGeometry = new SphereGeometry(6000, 48, 24);
	const deckMaterial = new MeshBasicNodeMaterial();
	deckMaterial.side = BackSide;
	deckMaterial.transparent = true;
	deckMaterial.depthWrite = false;
	deckMaterial.fog = false;
	const look = positionWorld.sub(cameraPosition).normalize();
	const up = look.y.max(0);
	const flat = look.xz.div(up.add(0.12));
	const masses = flat
		.mul(1.3)
		.add(vec2(time.mul(0.008), time.mul(0.003)))
		.x.sin()
		.mul(
			flat
				.mul(1.7)
				.add(vec2(time.mul(-0.004), time.mul(0.006)))
				.y.sin()
		)
		.mul(0.5)
		.add(flat.mul(4.1).add(time.mul(0.01)).x.add(flat.y.mul(3.3)).sin().mul(0.25));
	const deckShade = mix(float(1), float(0.5), smoothstep(0.0, 0.5, up)).mul(
		masses.mul(0.18).add(0.92)
	);
	deckMaterial.colorNode = atmosphere.fogColor.mul(deckShade).mul(flashU.mul(3).add(1));
	deckMaterial.opacityNode = overcastU.mul(0.97);
	const deck = new Mesh(deckGeometry, deckMaterial);
	deck.frustumCulled = false;
	deck.renderOrder = -1;
	deck.visible = overcastU.value > 0.001;
	scene.add(deck);

	// ── Rain streaks ───────────────────────────────────────
	// Each drop is four corners of one quad: a random place in the box, and
	// which corner it is (across -1/+1, along 0/1).
	const positions = new Float32Array(dropCount * 4 * 3);
	const seeds = new Float32Array(dropCount * 4 * 3);
	const corners = new Float32Array(dropCount * 4 * 2);
	const index = new Uint32Array(dropCount * 6);
	for (let i = 0; i < dropCount; i++) {
		const sx = Math.random();
		const sy = Math.random();
		const sz = Math.random();
		for (let c = 0; c < 4; c++) {
			const v = i * 4 + c;
			seeds.set([sx, sy, sz], v * 3);
			corners.set([c & 1 ? 1 : -1, c & 2 ? 1 : 0], v * 2);
		}
		index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
	}
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(positions, 3));
	geometry.setAttribute("seed", new BufferAttribute(seeds, 3));
	geometry.setAttribute("corner", new BufferAttribute(corners, 2));
	geometry.setIndex(new BufferAttribute(index, 1));

	const seed = attribute("seed", "vec3");
	const corner = attribute("corner", "vec2");
	// Wind leans the rain over, harder in a storm.
	const lean = vec3(0.9, 0, 0.35).mul(stormU.mul(2.2).add(0.6));
	const velocity = vec3(lean.x, -FALL, lean.z);
	const fallen = time.mul(FALL).add(seed.y.mul(HEIGHT));
	const drift = fallen.div(FALL);
	const wrap = (s: FloatNode, c: FloatNode, push: FloatNode): FloatNode =>
		mod(
			s
				.mul(BOX * 2)
				.add(push)
				.sub(c),
			BOX * 2
		)
			.sub(BOX)
			.add(c);
	const dropX = wrap(seed.x, cameraPosition.x, drift.mul(lean.x));
	const dropZ = wrap(seed.z, cameraPosition.z, drift.mul(lean.z));
	const dropY = cameraPosition.y.add(HEIGHT * 0.45).sub(mod(fallen, HEIGHT));
	const drop = vec3(dropX, dropY, dropZ);
	// A streak as long as the drop falls in a thirtieth of a second, turned
	// side-on to the camera.
	const along = velocity.normalize();
	const toCamera = cameraPosition.sub(drop).normalize();
	const across = along.cross(toCamera).normalize();
	const length = float(0.28).add(seed.x.mul(0.22));
	const width = float(0.011).add(cameraPosition.sub(drop).length().mul(0.0016));
	const material = new MeshBasicNodeMaterial();
	material.transparent = true;
	material.depthWrite = false;
	material.blending = NormalBlending;
	material.side = DoubleSide;
	material.fog = true;
	material.positionNode = drop
		.sub(along.mul(corner.y.mul(length)))
		.add(across.mul(corner.x.mul(width)));
	// Only a share of the drops fall in light rain; the rest stay hidden.
	const present = smoothstep(seed.z.mul(0.9).add(0.05), seed.z.mul(0.9).add(0.12), rainU);
	const distance = cameraPosition.sub(positionWorld).length();
	const nearFade = smoothstep(0.6, 2.4, distance).mul(smoothstep(BOX, BOX * 0.55, distance));
	// Brightest at the head of the streak, and caught by lightning.
	const head = float(1).sub(corner.y).mul(0.6).add(0.4);
	// As bright as the haze it falls through, so it reads in any light.
	material.colorNode = atmosphere.fogColor.mul(flashU.mul(2).add(1.3));
	material.opacityNode = present.mul(nearFade).mul(head).mul(rainU.mul(0.14).add(0.16));
	const streaks = new Mesh(geometry, material);
	streaks.frustumCulled = false;
	streaks.userData.mainViewOnly = true;
	streaks.renderOrder = 2;
	streaks.visible = rain > 0.001;
	scene.add(streaks);

	// ── Rain on the water ─────────────────────────────────
	// Drops land on a jittered grid; each cell's ring grows and fades on its
	// own clock. Three grids at different sizes hide the pattern.
	const rings = (xz: Vec2Node, cellSize: number, rate: number, salt: number) => {
		const p = xz.div(cellSize);
		const cell = floor(p);
		const local = fract(p).sub(0.5);
		const r = hash(cell.add(salt));
		const centre = vec2(hash(cell.add(salt + 17.1)), hash(cell.add(salt + 41.7)))
			.sub(0.5)
			.mul(0.5);
		const age = fract(time.mul(rate).add(r));
		const offset = local.sub(centre);
		const d = offset.length();
		const radius = age.mul(0.42);
		const ring = d.sub(radius).div(0.045);
		// A ridge that runs outward: its slope points away from the centre.
		const profile = ring.mul(exp(ring.mul(ring).negate())).negate();
		// Only some cells have a drop in light rain.
		const live = smoothstep(r.mul(0.85), r.mul(0.85).add(0.1), rainU);
		const fade = float(1).sub(age).pow(2);
		return offset.div(d.max(0.001)).mul(
			profile
				.mul(fade)
				.mul(live)
				.mul(0.55 / cellSize)
		) as Vec2Node;
	};
	const slopeAt = (xz: Vec2Node): Vec2Node => {
		const distance = cameraPosition.xz.sub(xz).length();
		// Rings smaller than a pixel only alias: fade them out with distance.
		const near = smoothstep(42, 8, distance);
		const drops = rings(xz, 0.55, 1.15, 3.1)
			.add(rings(xz, 0.83, 0.9, 11.7))
			.add(rings(xz, 1.31, 0.72, 29.3))
			.mul(near.mul(rainU.min(1)).mul(0.06));
		// The wind ahead of a storm stands the small waves up everywhere.
		const gustA = vec2(
			xz.x.mul(0.9).add(time.mul(1.7)).sin(),
			xz.y.mul(1.1).sub(time.mul(1.3)).sin()
		);
		const gustB = vec2(
			xz.x.mul(2.3).add(xz.y.mul(1.4)).add(time.mul(3.1)).cos(),
			xz.y.mul(2.7).sub(xz.x.mul(0.8)).add(time.mul(2.6)).sin()
		);
		const chop = gustA
			.mul(0.05)
			.add(gustB.mul(0.035))
			.mul(stormU)
			.mul(smoothstep(260, 30, distance));
		let swell = vec2(0, 0) as Vec2Node;
		for (const w of SWELL) {
			const theta = xz.dot(vec2(w.dx, w.dz)).mul(w.k).sub(time.mul(w.omega)).add(w.phase);
			swell = swell.add(vec2(w.dx, w.dz).mul(theta.cos().mul(w.height * w.k))) as Vec2Node;
		}
		return drops.add(chop).add(swell.mul(stormU)) as Vec2Node;
	};

	// ── The light under cloud ──────────────────────────────
	const mixNum = (a: number, b: number, t: number) => a + (b - a) * t;
	const mixRgb = (a: number[], b: number[], t: number) =>
		a.map((v, i) => mixNum(v, b[i], t)) as [number, number, number];
	const grey = (c: number[], k: number) => {
		const l = (c[0] + c[1] + c[2]) / 3;
		// Storm light is cold: a slate blue-grey.
		return [l * k * 0.94, l * k * 1.02, l * k * 1.16];
	};
	const shade = (s: LightSettings): LightSettings => {
		const w = overcastOf();
		const lit = 1 + flash * 2.4;
		// The sky dome cannot be dimmed on its own, so the whole exposure
		// comes down and the lights that fill the scene go up to meet it:
		// the sky ends up darker than the land, as it is under storm cloud.
		return {
			...s,
			sunColor: mixRgb(s.sunColor, grey(s.sunColor, 0.9), w),
			sunIntensity: s.sunIntensity * mixNum(1, 0.08, w),
			skyColor: mixRgb(s.skyColor, grey(s.skyColor, 0.85), w),
			groundColor: mixRgb(s.groundColor, grey(s.groundColor, 0.8), w * 0.7),
			hemiIntensity: s.hemiIntensity * mixNum(1, 1.35, w) * lit,
			fogColor: mixRgb(s.fogColor, grey(s.fogColor, 0.6), w),
			fogDensity: s.fogDensity * mixNum(1, 2.3, w),
			turbidity: mixNum(s.turbidity, 4, w),
			rayleigh: mixNum(s.rayleigh, 0.7, w),
			mie: s.mie * mixNum(1, 0.5, w),
			mieG: mixNum(s.mieG, 0.6, w),
			cloudCoverage: mixNum(s.cloudCoverage, 0.97, w),
			cloudDensity: mixNum(s.cloudDensity, 0.95, w),
			exposure: s.exposure * mixNum(1, 0.5, w) * (1 + flash * 1.6),
		};
	};

	const update = (dt: number, camera: Vector3) => {
		deck.position.copy(camera);
		const was = rain;
		rain += (target - rain) * (1 - Math.exp(-dt / 3.5));
		if (Math.abs(target - rain) < 0.002) rain = target;
		const stormTarget = thunder ? 1 : 0;
		storm += (stormTarget - storm) * (1 - Math.exp(-dt / 3.5));
		if (Math.abs(stormTarget - storm) < 0.002) storm = stormTarget;
		rainU.value = rain;
		stormU.value = storm;
		overcastU.value = overcastOf();
		deck.visible = overcastU.value > 0.001;
		streaks.visible = rain > 0.001 || was > 0.001;

		let struck: number | null = null;
		if (storm > 0.6) {
			nextStrike -= dt;
			if (nextStrike <= 0) {
				nextStrike = 7 + Math.random() * 14;
				// A main stroke and two or three return strokes.
				strike = [[0, 1]];
				let at = 0.06;
				for (let k = 0; k < 2 + Math.floor(Math.random() * 2); k++) {
					strike.push([at, 0.35 + Math.random() * 0.5]);
					at += 0.05 + Math.random() * 0.12;
				}
				strikeAge = 0;
				struck = 400 + Math.random() * 1600;
			}
		}
		flash = 0;
		if (strike.length) {
			strikeAge += dt;
			for (const [start, peak] of strike) {
				const t = strikeAge - start;
				if (t >= 0) flash = Math.max(flash, peak * Math.exp(-t / 0.05));
			}
			if (strikeAge > 1.2) strike = [];
		}
		flashU.value = flash;
		return struck;
	};

	return {
		get rain() {
			return rain;
		},
		get storm() {
			return storm;
		},
		get flash() {
			return flash;
		},
		get changing() {
			return flash > 0.001 || strike.length > 0 || rain !== target || storm !== (thunder ? 1 : 0);
		},
		set: (next) => {
			target = RAIN[next];
			thunder = next === "storm";
		},
		slopeAt,
		heightAt: (x, z, t) => {
			if (storm <= 0) return 0;
			let h = 0;
			for (const w of SWELL)
				h += w.height * Math.sin((x * w.dx + z * w.dz) * w.k - t * w.omega + w.phase);
			return h * storm;
		},
		shade,
		update,
		dispose: () => {
			scene.remove(streaks, deck);
			geometry.dispose();
			material.dispose();
			deckGeometry.dispose();
			deckMaterial.dispose();
		},
	};
};
