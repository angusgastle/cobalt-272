import { uniform } from "three/tsl";
import {
	ACESFilmicToneMapping,
	PCFShadowMap,
	PerspectiveCamera,
	Scene,
	Vector3,
	WebGPURenderer,
} from "three/webgpu";
import { type LakeAssets, loadLakeAssets } from "./assets";
import { createLakeAudio, type LakeCue } from "./audio";
import { createBoat } from "./boat";
import { createCameraRig, SHOWCASE_DISTANCE } from "./camera";
import { createHotspots, HOTSPOT_RADIUS, type HotspotSpot } from "./hotspots";
import { createNoiseTexture } from "./noise-texture";
import { createPost } from "./post";
import {
	type GradePreset,
	LIGHT_PRESETS,
	type LightPreset,
	type LightSettings,
	WATER_PRESETS,
	type WaterPreset,
	type WaterSettings,
	type WeatherPreset,
} from "./presets";
import { createRipples } from "./ripples";
import { createHotspotScreen } from "./screen";
import { createAtmosphere } from "./sky";
import { createTerrain, FOCUS, shoreDistance } from "./terrain";
import type { TreeMode } from "./types";
import { createUnderwater } from "./underwater";
import { createVegetation } from "./vegetation";
import { createWakeSim, shownHeight } from "./wake-sim";
import { createWater } from "./water";
import { createWeather } from "./weather";
import { createWildlife } from "./wildlife";

export interface LakeOptions {
	/** Fewer instances, smaller buffers and a lower pixel-ratio cap. */
	lite: boolean;
	reducedMotion: boolean;
	light: LightPreset;
	water: WaterPreset;
	grade: GradePreset;
	weather: WeatherPreset;
	trees: TreeMode;
	/** Called about twice a second with the smoothed frame time. */
	onStats?: (frameMs: number, pixelRatio: number) => void;
	/** Places on the water where parking the boat raises a screen. */
	hotspots?: readonly LakeHotspotSpot[];
	/** The boat has parked on a hotspot (its id), or has been let go (null). */
	onHotspot?: (id: string | null) => void;
	/** Called several times a second while driving, for the on-screen gauges. */
	onHud?: (hud: LakeHud) => void;
	/** The boat's evening lights have been switched on or off. */
	onBoatLights?: (on: boolean) => void;
	/** The ballast tanks have been set filling (true) or emptying (false). */
	onBallast?: (on: boolean) => void;
	/** How far the start-up has got, 0 to 1, for a loading bar. */
	onProgress?: (fraction: number) => void;
}

/** A hotspot and what its screen says. */
export interface LakeHotspotSpot extends HotspotSpot {
	eyebrow: string;
	headline: string;
	body: string;
	/** The badge artwork shown on the screen. */
	image: string;
}

/** The screen stands this far beyond the boat, and is at most this wide. */
const SCREEN_BEYOND = 20;
const SCREEN_MAX_WIDTH = 30;

export interface LakeHud {
	/** 0..1 boost left in the tank, and whether it is being spent. */
	boostReserve: number;
	boosting: boolean;
	drifting: boolean;
	/** The closest hotspot not yet collected, if any are left. */
	nearest: {
		id: string;
		/** Metres from the boat. */
		distance: number;
		/** Radians clockwise from dead ahead. */
		bearing: number;
	} | null;
}

export interface LakeHandle {
	setLight: (preset: LightPreset) => void;
	setWater: (preset: WaterPreset) => void;
	setGrade: (preset: GradePreset) => void;
	/** Clear skies, passing showers, or a thunderstorm; eases over a few seconds. */
	setWeather: (preset: WeatherPreset) => void;
	/** Toggle spatial ambient nature & boat soundscape. */
	setSound: (on: boolean) => Promise<boolean>;
	/** Music from the boat's tower speakers; resolves to whether it plays. */
	setMusic: (on: boolean) => Promise<boolean>;
	/**
	 * Take the boat's helm (the camera cranes round behind it), or return to
	 * the bank while the boat takes itself home. `held` is a drive key
	 * already down (the W that started it).
	 */
	setDriving: (on: boolean, held?: string) => void;
	/** Steer from a touch pad: throttle and helm, each -1 to 1. */
	setDriveInput: (throttle: number, helm: number) => void;
	/** Drift and boost from touch buttons. */
	setDriveAssist: (drift: boolean, boost: boolean) => void;
	/** Switch the boat's evening lights. They only come on at dusk. */
	setBoatLights: (on: boolean) => void;
	/** Fill or empty the ballast tanks: a deeper boat and a much bigger wake. */
	setBallast: (on: boolean) => void;
	/** Which hotspots have been collected: their rings go quiet. */
	setCollected: (ids: readonly string[]) => void;
	/** Leave the hotspot the boat is parked on and hand the helm back. */
	releaseHotspot: () => void;
	/** Play a one-shot sound effect (silent while sound is off). */
	cue: (name: LakeCue) => void;
	dispose: () => void;
}

/** Thrown when the browser cannot give us a real WebGPU backend. */
export class LakeUnsupportedError extends Error {
	constructor(message = "WebGPU is not available") {
		super(message);
		this.name = "LakeUnsupportedError";
	}
}

type Numeric = number | number[];

/** Blend two settings objects made of numbers and number tuples. */
const blend = <T extends object>(from: T, to: T, t: number): T => {
	const out: Record<string, Numeric> = {};
	for (const key of Object.keys(to)) {
		const a = (from as Record<string, Numeric>)[key];
		const b = (to as Record<string, Numeric>)[key];
		out[key] =
			Array.isArray(a) && Array.isArray(b)
				? a.map((v, i) => a[i] + (b[i] - v) * t)
				: (a as number) + ((b as number) - (a as number)) * t;
	}
	return out as T;
};

const BANK_RIPPLE_CENTER = { x: 1, z: -6 };
const RIPPLE_SIZE = 44;
/** Wide natural lens (~58° vertical FOV) matching the reference target's depth & framing. */
const BASE_FOV = 58;

export const createLake = async (
	canvas: HTMLCanvasElement,
	options: LakeOptions
): Promise<LakeHandle> => {
	// Start-up runs in stages, each a share of the loading bar. Between them
	// the page gets a frame, so the bar keeps moving instead of freezing
	// through one long stall.
	let reported = 0;
	const report = (fraction: number) => {
		if (fraction <= reported) return;
		reported = Math.min(1, fraction);
		options.onProgress?.(reported);
	};
	// (A hidden tab gets no frames: the timeout carries the start-up on there.)
	const breathe = () =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, 100);
			requestAnimationFrame(() =>
				setTimeout(() => {
					clearTimeout(timer);
					resolve();
				}, 0)
			);
		});
	// Start the downloads first so they overlap with renderer start-up.
	const assetsLoading = loadLakeAssets(options.trees, (done, total) =>
		report(0.05 + 0.3 * (done / total))
	);
	assetsLoading.catch(() => {});
	const renderer = new WebGPURenderer({
		canvas,
		antialias: true,
		powerPreference: "high-performance",
	});
	await renderer.init();
	report(0.05);

	const backend = renderer.backend as { isWebGPUBackend?: boolean };
	if (backend.isWebGPUBackend !== true) {
		renderer.dispose();
		throw new LakeUnsupportedError("The renderer fell back to WebGL");
	}

	const { lite, reducedMotion } = options;
	let assets: LakeAssets;
	try {
		assets = await assetsLoading;
	} catch (error) {
		renderer.dispose();
		throw error;
	}
	report(0.35);
	await breathe();
	renderer.toneMapping = ACESFilmicToneMapping;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = PCFShadowMap;

	const scene = new Scene();
	const camera = new PerspectiveCamera(BASE_FOV, 1, 0.25, 9500);
	const time = uniform(0);

	const atmosphere = createAtmosphere(scene, lite ? 1024 : 2048);
	const noiseTexture = createNoiseTexture();
	const terrain = createTerrain(
		time,
		noiseTexture,
		{ forest: assets.groundForest, bed: assets.groundBed, rock: assets.groundRock },
		lite ? 240 : 380
	);
	scene.add(terrain.mesh);

	const ripples = createRipples(
		BANK_RIPPLE_CENTER.x,
		BANK_RIPPLE_CENTER.z,
		RIPPLE_SIZE,
		lite ? 160 : 256
	);
	const hotspots = createHotspots(scene, options.hotspots ?? [], ripples, time);
	const weather = createWeather(scene, atmosphere, time, options.weather, lite ? 2500 : 6000);
	const wake = createWakeSim(84, lite ? 128 : 256);
	/** The wake's height under the camera is read back at this probe. */
	const CAMERA_PROBE = wake.probes - 1;
	const water = createWater(
		scene,
		time,
		atmosphere,
		ripples,
		lite ? 0.3 : 0.5,
		(xz) => hotspots.slopeAt(xz).add(weather.slopeAt(xz)),
		wake,
		weather.heightAt,
		lite ? 128 : 256
	);
	scene.add(water.mesh);
	report(0.42);
	await breathe();

	const vegetation = createVegetation(
		scene,
		time,
		noiseTexture,
		assets,
		atmosphere,
		lite
			? {
					conifers: 800,
					broadleaf: 650,
					willows: 8,
					slopeTrees: 2500,
					logs: 6,
					lilyPads: 110,
					bushes: 2100,
					herbs: 750,
					fallenTrunks: 14,
					stumps: 18,
					driftwood: 50,
					rocks: 180,
					snags: 26,
					bedRocks: 60,
					bedLogs: 14,
					deepWeed: 900,
					ferns: 460,
					reeds: 4200,
					bulrushes: 420,
				}
			: {
					conifers: 2050,
					broadleaf: 1850,
					willows: 18,
					slopeTrees: 6500,
					logs: 12,
					lilyPads: 280,
					bushes: 5400,
					herbs: 1900,
					fallenTrunks: 36,
					stumps: 48,
					driftwood: 150,
					rocks: 420,
					snags: 60,
					bedRocks: 170,
					bedLogs: 36,
					deepWeed: 3200,
					ferns: 1300,
					reeds: 12500,
					bulrushes: 1000,
				},
		{ mode: options.trees, renderer, lite }
	);
	report(0.5);
	await breathe();
	const wildlife = createWildlife(scene, time, lite ? 4 : 7, lite ? 16 : 30, (x, z, strength) => {
		ripples.drop(x, z, strength, 0.3);
		// Heard only from close by.
		if (Math.hypot(camera.position.x - x, camera.position.z - z) < 35) audio.cue("splash");
	});

	const boat = createBoat(
		scene,
		assets.boat,
		ripples,
		atmosphere,
		time,
		noiseTexture,
		water,
		wake,
		lite ? 700 : 1500
	);
	const underwaterLife = createUnderwater(
		scene,
		time,
		noiseTexture,
		assets.barkFir,
		atmosphere,
		lite
	);
	const screen = createHotspotScreen(scene, time);
	const rig = createCameraRig(camera, canvas, reducedMotion);
	const audio = createLakeAudio();
	// The tower speakers the music plays from, and scratch for placing it.
	const speakerNodes = [
		assets.boat.getObjectByName("tower-speaker--1"),
		assets.boat.getObjectByName("tower-speaker-1"),
	];
	const speakerAt = [new Vector3(), new Vector3()];
	const earForward = new Vector3();
	const earUp = new Vector3();
	const horizonPoint = new Vector3();

	const SHADOW_LAYER = 1;
	const MIRROR_LAYER = 2;
	scene.traverse((object) => {
		if (object.userData.standIn) {
			object.layers.set(SHADOW_LAYER);
			object.layers.enable(MIRROR_LAYER);
			return;
		}
		if (object.userData.mainViewOnly) return;
		object.layers.enable(MIRROR_LAYER);
		if (object.castShadow) object.layers.enable(SHADOW_LAYER);
	});
	atmosphere.sun.shadow.camera.layers.set(SHADOW_LAYER);
	water.setReflectionLayer(camera, MIRROR_LAYER);

	const post = createPost(
		renderer,
		scene,
		camera,
		atmosphere,
		0.042,
		!lite,
		!lite,
		!lite,
		!reducedMotion,
		noiseTexture
	);

	// ── Presets, blended smoothly over 1.5 seconds ──────────
	let light: LightSettings = LIGHT_PRESETS[options.light];
	let lightFrom = light;
	let lightTo = light;
	let lightT = 1;
	let waterSettings: WaterSettings = WATER_PRESETS[options.water];
	let waterFrom = waterSettings;
	let waterTo = waterSettings;
	let waterT = 1;
	let gradeFrom = options.grade === "storm" ? 1 : 0;
	let gradeTo = gradeFrom;
	let gradeT = 1;

	const applyLight = () => {
		const shown = weather.shade(light);
		atmosphere.apply(shown);
		boat.syncLight(shown);
		renderer.toneMappingExposure = shown.exposure;
	};
	applyLight();
	water.apply(waterSettings);
	post.setStormGrade(gradeFrom);

	// ── Sizing and anti-thrashing dynamic resolution ────────
	// Below the screen's own ratio the canvas is upscaled, which softens the
	// whole frame; the dynamic resolution below brings it down if it is slow.
	const pixelRatioCap = lite ? 1.25 : 1.6;
	let resolutionScale = 1;
	let baseFov = BASE_FOV;
	let fovOffset = 0;
	let driving = false;

	// ── Hotspots ────────────────────────────────────────────
	let collected: readonly string[] = [];
	let docked: string | null = null;
	/** The spot just left: it cannot re-trigger until the boat has moved off. */
	let rearm: string | null = null;
	let parkedFor = 0;
	/**
	 * Hotspots arm (thicken the water and open below a gentle 2.4 m/s) only
	 * once the boat has gone ARM_DISTANCE metres from where the helm was
	 * taken and is clear of every hotspot's thick water. Until then there is
	 * no thick water, and a spot opens only if the boat really stops in it.
	 * The bay is narrow and every spot in it lies on the line the boat leaves
	 * its mooring on: this way the first one never catches a boat on its way
	 * out (or one the player has just let go of) unless the player stops on
	 * it, and once the boat is out on the lake the spots behave as before.
	 */
	let hotspotsArmed = false;
	const helmTakenAt = new Vector3();
	const ARM_DISTANCE = 30;
	const STOPPED = 0.5;
	let hudTimer = 0;
	/** Seconds until a loon next calls from across the water: rare, so it stays a moment. */
	let loonIn = 45 + Math.random() * 45;

	// ── Boat lights: L at the helm, at dusk ─────────────────
	let lightName: LightPreset = options.light;
	const setBoatLights = (on: boolean) => {
		const next = on && lightName === "dusk";
		if (next === boat.lights) return;
		boat.setLights(next);
		options.onBoatLights?.(next);
	};
	const onLightsKey = (e: KeyboardEvent) => {
		if (e.key.toLowerCase() !== "l" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
		if (!driving || lightName !== "dusk") return;
		const target = e.target as HTMLElement | null;
		if (target?.closest("input, textarea, select, [contenteditable]")) return;
		setBoatLights(!boat.lights);
	};
	window.addEventListener("keydown", onLightsKey);

	// ── Ballast: B at the helm ──────────────────────────────
	const setBallast = (on: boolean) => {
		if (on === boat.ballast) return;
		boat.setBallast(on);
		options.onBallast?.(on);
	};
	const onBallastKey = (e: KeyboardEvent) => {
		if (e.key.toLowerCase() !== "b" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
		if (!driving) return;
		const target = e.target as HTMLElement | null;
		if (target?.closest("input, textarea, select, [contenteditable]")) return;
		setBallast(!boat.ballast);
	};
	window.addEventListener("keydown", onBallastKey);

	/**
	 * Park at a hotspot: pick the view with the most open water behind the
	 * boat, stand the screen there, and bring the camera round to face it.
	 */
	const dockAt = (id: string) => {
		docked = id;
		boat.setHold(true);
		const bx = boat.position.x;
		const bz = boat.position.z;
		const wide = camera.aspect > 1.15;
		// How much of the view the screen may fill at its distance, through
		// the long lens the camera is about to change to.
		const halfV = Math.tan(((baseFov - 17) * Math.PI) / 180 / 2);
		const viewWidth = 2 * (SCREEN_BEYOND + SHOWCASE_DISTANCE) * halfV * camera.aspect;
		const width = Math.min(SCREEN_MAX_WIDTH, viewWidth * (wide ? 0.72 : 0.9));

		// Every bearing round the boat is a candidate. First it must have open
		// water under the screen and the camera, clear of overhanging trees;
		// among those, the best looks away from the sun's glare and shows the
		// boat from a stern quarter, which is its good side.
		const sun = atmosphere.sunDirection.value;
		const sunFlat = Math.hypot(sun.x, sun.z) || 1;
		let best = boat.heading + 0.85;
		let bestScore = Number.NEGATIVE_INFINITY;
		for (let step = 0; step < 36; step++) {
			const azimuth = (step * Math.PI) / 18;
			const sx = Math.sin(azimuth);
			const sz = Math.cos(azimuth);
			let room = -shoreDistance(bx + sx * SHOWCASE_DISTANCE, bz + sz * SHOWCASE_DISTANCE) + 6;
			for (const along of [-0.5, 0, 0.5]) {
				room = Math.min(
					room,
					-shoreDistance(
						bx - sx * SCREEN_BEYOND + sz * width * along,
						bz - sz * SCREEN_BEYOND - sx * width * along
					)
				);
			}
			// The camera looks along (-sx, -sz); 1 means straight at the sun.
			const intoSun = (-sx * sun.x - sz * sun.z) / sunFlat;
			const offQuarter = Math.min(
				...[0.85, -0.85].map((quarter) =>
					Math.abs(
						Math.atan2(
							Math.sin(azimuth - boat.heading - quarter),
							Math.cos(azimuth - boat.heading - quarter)
						)
					)
				)
			);
			const score =
				(room >= 10 ? 100 : room * 5) - Math.max(0, intoSun + 0.3) * 16 - offQuarter * 2.5;
			if (score > bestScore) {
				bestScore = score;
				best = azimuth;
			}
		}
		// Come round the short way from where the camera is now.
		const current = Math.atan2(camera.position.x - bx, camera.position.z - bz);
		best = current + Math.atan2(Math.sin(best - current), Math.cos(best - current));

		const spot = (options.hotspots ?? []).find((item) => item.id === id);
		if (spot) {
			const fresh = !collected.includes(id);
			const total = options.hotspots?.length ?? 0;
			screen.show(
				{
					eyebrow: spot.eyebrow,
					headline: spot.headline,
					body: spot.body,
					image: spot.image,
					fresh,
					tally: `${collected.length + (fresh ? 1 : 0)} of ${total} badges`,
				},
				{
					x: bx - Math.sin(best) * SCREEN_BEYOND,
					z: bz - Math.cos(best) * SCREEN_BEYOND,
					facing: best,
					width,
					bottom: wide ? 3.1 : 3.9,
					layout: wide ? "wide" : "tall",
				}
			);
		}
		rig.setShowcase(true, best);
		audio.cue("dock");
		options.onHotspot?.(id);
	};

	const releaseHotspot = (announce: boolean) => {
		if (!docked) return;
		rearm = docked;
		docked = null;
		parkedFor = 0;
		boat.setHold(false);
		rig.setShowcase(false);
		screen.hide();
		if (announce) audio.cue("leave");
		options.onHotspot?.(null);
	};
	let interacting = false;
	let interactionCooldown = 0;
	const basePixelRatio = () => Math.min(window.devicePixelRatio || 1, pixelRatioCap);

	const resize = () => {
		const parent = canvas.parentElement;
		const width = Math.max(1, parent?.clientWidth ?? window.innerWidth);
		const height = Math.max(1, parent?.clientHeight ?? window.innerHeight);
		renderer.setPixelRatio(basePixelRatio() * resolutionScale);
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		baseFov = camera.aspect < 1 ? BASE_FOV + (1 - camera.aspect) * 24 : BASE_FOV;
		camera.fov = baseFov + fovOffset;
		camera.updateProjectionMatrix();
	};
	resize();
	const resizeObserver = new ResizeObserver(resize);
	if (canvas.parentElement) resizeObserver.observe(canvas.parentElement);

	// ── Pointer ripples & interaction tracking ──────────────
	const rayOrigin = new Vector3();
	const rayDirection = new Vector3();
	let lastStampX = Number.NaN;
	let lastStampZ = Number.NaN;

	const waterPoint = (e: PointerEvent) => {
		const rect = canvas.getBoundingClientRect();
		const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
		rayOrigin.copy(camera.position);
		rayDirection.set(nx, ny, 0.5).unproject(camera).sub(rayOrigin).normalize();
		if (rayDirection.y > -0.02) return null;
		const t = -rayOrigin.y / rayDirection.y;
		if (t > 55) return null;
		return { x: rayOrigin.x + rayDirection.x * t, z: rayOrigin.z + rayDirection.z * t };
	};

	const onPointerMove = (e: PointerEvent) => {
		interactionCooldown = 2.0;
		const point = waterPoint(e);
		if (!point) return;
		const moved = Math.hypot(point.x - lastStampX, point.z - lastStampZ);
		if (moved < 0.35) return;
		lastStampX = point.x;
		lastStampZ = point.z;
		ripples.stamp(point.x, point.z, 0.032, 0.36);
	};
	const onPointerDown = (e: PointerEvent) => {
		interacting = true;
		interactionCooldown = 2.5;
		const point = waterPoint(e);
		if (point) ripples.drop(point.x, point.z, 0.038, 0.42);
	};
	const onPointerUp = () => {
		interacting = false;
	};
	canvas.addEventListener("pointermove", onPointerMove);
	canvas.addEventListener("pointerdown", onPointerDown);
	window.addEventListener("pointerup", onPointerUp);

	// ── Frame loop ──────────────────────────────────────────
	let last = performance.now();
	let lastRenderAt = last;
	let elapsed = 0;
	let wasUnderwater = false;
	let surfaced = 0;
	let frameMs = 16.7;
	let slowFor = 0;
	let fastFor = 0;
	let warmup = 4;
	let justRaised = false;
	let raiseLocked = false;
	let statsTimer = 0;
	let nextRise = 2.5;
	let sprayLevel = 0;
	let disposed = false;
	const timeScale = reducedMotion ? 0.3 : 1;

	atmosphere.sun.shadow.autoUpdate = false;
	let frameCount = 0;
	// The first frames compile pipelines and upload textures, and show it:
	// the scene is handed over only once it is drawing steadily.
	let settle: (() => void) | null = null;
	const settled = new Promise<void>((resolve) => {
		settle = resolve;
	});
	let steadyFrames = 0;

	const frame = () => {
		if (disposed) return;
		const now = performance.now();

		// Smart 60 Hz pacing on 120 Hz ProMotion screens when idle on the bank:
		// prevents burning 2x laptop GPU/battery during calm ambient viewing while
		// unlocking full native refresh rate immediately during pointer drags or boat driving!
		const highRateNeeded =
			driving ||
			boat.autopilot ||
			interacting ||
			interactionCooldown > 0 ||
			lightT < 1 ||
			waterT < 1 ||
			gradeT < 1;
		if (!highRateNeeded && now - lastRenderAt < 15.2) {
			return;
		}
		const rawMs = now - lastRenderAt;
		lastRenderAt = now;
		last = now;
		if (settle) {
			steadyFrames = rawMs < 34 ? steadyFrames + 1 : 0;
			report(0.9 + 0.1 * Math.min(1, steadyFrames / 45));
			if (steadyFrames >= 45) {
				settle();
				settle = null;
			}
		}

		// Shadow map updates every 2nd frame while moving/driving, every 3rd frame when calm on the bank.
		const shadowInterval = driving ? 2 : 3;
		if (frameCount++ % shadowInterval === 0) atmosphere.sun.shadow.needsUpdate = true;

		const dt = Math.min(rawMs / 1000, 0.1);
		if (interactionCooldown > 0) interactionCooldown = Math.max(0, interactionCooldown - dt);
		elapsed += dt * timeScale;
		time.value = elapsed;

		const weatherMoving = weather.changing;
		const strike = weather.update(dt, camera.position);
		if (strike !== null) audio.thunder(strike);
		if (lightT < 1) {
			lightT = Math.min(1, lightT + dt / 1.5);
			light = blend(lightFrom, lightTo, lightT * lightT * (3 - 2 * lightT));
			applyLight();
		} else if (weatherMoving || weather.changing) {
			applyLight();
		}
		if (waterT < 1) {
			waterT = Math.min(1, waterT + dt / 1.5);
			waterSettings = blend(waterFrom, waterTo, waterT);
			water.apply(waterSettings);
		}
		if (gradeT < 1) {
			gradeT = Math.min(1, gradeT + dt / 0.9);
			const smooth = gradeT * gradeT * (3 - 2 * gradeT);
			post.setStormGrade(gradeFrom + (gradeTo - gradeFrom) * smooth);
		}

		// A fish breaks the surface now and then when watching from the bank.
		nextRise -= dt;
		if (nextRise <= 0) {
			nextRise = reducedMotion ? 9 : 2.8 + Math.random() * 5;
			if (!driving) {
				// Every other time it is the mother duck paddling, not a fish.
				if (Math.random() < 0.45) {
					const d = wildlife.duckAt();
					ripples.drop(d.x, d.z, 0.01, 0.22);
				} else {
					const f = wildlife.randomFish();
					ripples.drop(f.x, f.z, 0.022, 0.32);
				}
			}
		}

		wildlife.update(dt * timeScale, elapsed);
		// Now and then a loon calls from somewhere across the water: never more
		// than once a minute, and only counted down while it can be heard.
		if (audio.enabled) {
			loonIn -= dt;
			if (loonIn <= 0) {
				loonIn = 60 + Math.random() * 60;
				// About one call in twelve (once every twenty minutes or so) is
				// not a loon at all.
				if (Math.random() < 1 / 12) audio.wail(Math.random() * 2 - 1);
				else audio.loon(Math.random() * 2 - 1);
			}
		}
		hotspots.update(dt * timeScale, elapsed, water, boat);

		// Hotspots: coasting over one thickens the water so the boat settles,
		// and once it has all but stopped inside the ring the hotspot opens.
		if (driving) {
			if (
				!hotspotsArmed &&
				Math.hypot(boat.position.x - helmTakenAt.x, boat.position.z - helmTakenAt.z) >
					ARM_DISTANCE &&
				hotspots.spots.every(
					(spot) =>
						Math.hypot(spot.x - boat.position.x, spot.z - boat.position.z) > HOTSPOT_RADIUS * 1.5
				)
			) {
				hotspotsArmed = true;
			}
			let drag = 0;
			let parkedOn: string | null = null;
			let nearest: LakeHud["nearest"] = null;
			const fx = -Math.sin(boat.heading);
			const fz = -Math.cos(boat.heading);
			for (const spot of hotspots.spots) {
				const dx = spot.x - boat.position.x;
				const dz = spot.z - boat.position.z;
				const distance = Math.hypot(dx, dz);
				if (rearm === spot.id) {
					if (distance > HOTSPOT_RADIUS + 6) rearm = null;
				} else if (hotspotsArmed && distance < HOTSPOT_RADIUS * 1.5) {
					drag = 1;
					if (distance < HOTSPOT_RADIUS && Math.abs(boat.speed) < 2.4) parkedOn = spot.id;
				} else if (distance < HOTSPOT_RADIUS * 0.6 && Math.abs(boat.speed) < STOPPED) {
					// Unarmed: only a boat stopped right on the marker opens it.
					parkedOn = spot.id;
				}
				if (!collected.includes(spot.id) && (!nearest || distance < nearest.distance)) {
					// Forward is (fx, fz); its right-hand side is (-fz, fx).
					nearest = {
						id: spot.id,
						distance,
						bearing: Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz),
					};
				}
			}
			boat.setDrag(docked ? 0 : drag);
			if (!docked) {
				parkedFor = parkedOn ? parkedFor + dt : 0;
				if (parkedOn && parkedFor > 0.4) dockAt(parkedOn);
			}
			hudTimer += dt;
			if (hudTimer > 0.1 && options.onHud) {
				hudTimer = 0;
				options.onHud({
					boostReserve: boat.boostReserve,
					boosting: boat.boost > 0.3,
					drifting: boat.drift > 0.3,
					nearest,
				});
			}
		}

		boat.update(dt, elapsed);
		vegetation.setBoat(boat.position.x, boat.position.z, boat.heading);
		rig.update(dt, elapsed);
		// BRAG-TEMP-PROBE (remove)
		{ const g = globalThis as any; g.__lakeProbe = { boat, water, wake, renderer, model: assets.boat, elapsed, scene, camera }; }

		// Under the surface? Measured against the surface as it is drawn: the
		// flat lake, moved by the boat's wake. (The wind
		// waves' own height is only shading; measured against that, a lens a
		// few centimetres under the lake in a trough counted as above water,
		// and saw the world above through the near plane's hole in the lake.)
		// The blend is all above the surface, so a lens riding the waterline
		// does not flicker and one beneath it is always fully under.
		wake.setProbe(CAMERA_PROBE, camera.position.x, camera.position.z);
		const drawn = shownHeight(wake.probe(CAMERA_PROBE));
		const below = drawn - camera.position.y;
		const underwater = Math.min(1, Math.max(0, (below + 0.06) / 0.06));
		// Under water, light arrives scattered from all round as well as from
		// the sun, so a shadow is a soft, shallow dimming, never a black cut-out
		// (the hull's shadow under a low sun read as a hole in the bed).
		atmosphere.sun.shadow.intensity = 1 - underwater * 0.58;
		atmosphere.sun.shadow.radius = 1 + underwater * 3.5;
		if (audio.music || audio.enabled) {
			for (let i = 0; i < 2; i++) {
				const node = speakerNodes[i];
				if (node) node.getWorldPosition(speakerAt[i]);
				else speakerAt[i].set(boat.position.x, boat.position.y + 2.3, boat.position.z);
			}
			camera.getWorldDirection(earForward);
			earUp.setFromMatrixColumn(camera.matrixWorld, 1);
			audio.place({
				ear: camera.position,
				forward: earForward,
				up: earUp,
				speakers: [speakerAt[0], speakerAt[1]],
				facing: { x: Math.sin(boat.heading), y: -0.15, z: Math.cos(boat.heading) },
				// The transom, between the two quarter exhausts.
				engine: {
					x: boat.position.x + Math.sin(boat.heading) * 3.5,
					y: boat.position.y + 0.8,
					z: boat.position.z + Math.cos(boat.heading) * 3.5,
				},
				underwater,
			});
		}
		// Where the horizon crosses the screen, for the mirror the surface
		// makes of the lake beneath it.
		let horizonAt = 0.5;
		if (underwater > 0) {
			camera.getWorldDirection(horizonPoint);
			horizonPoint.y = 0;
			if (horizonPoint.lengthSq() > 1e-6) {
				horizonPoint.normalize().multiplyScalar(5000).add(camera.position);
				camera.updateMatrixWorld();
				horizonPoint.project(camera);
				horizonAt = 0.5 - horizonPoint.y * 0.5;
			}
		}
		underwaterLife.update(dt * timeScale, elapsed, boat, camera.position, underwater);
		water.setUnderwater(underwater, horizonAt);
		terrain.setUnderwater(underwater);
		post.setUnderwater(underwater, elapsed, below, horizonAt);
		// Coming up, the lens is left running with water.
		if (wasUnderwater && underwater < 0.5) surfaced = 1;
		wasUnderwater = underwater >= 0.5;
		surfaced = Math.max(0, surfaced - dt * 0.35);
		screen.update(dt);

		// The lens: long and flattering when parked at a hotspot, and kicked
		// wide by the boost so the shoreline rushes past.
		const boostFx = reducedMotion ? 0 : boat.boost;
		const fovTarget = docked ? -17 : boostFx * 9;
		fovOffset += (fovTarget - fovOffset) * (1 - Math.exp(-dt * (docked ? 1.6 : 3.5)));
		if (Math.abs(fovOffset) < 0.01 && fovTarget === 0) fovOffset = 0;
		if (Math.abs(camera.fov - (baseFov + fovOffset)) > 0.005) {
			camera.fov = baseFov + fovOffset;
			camera.updateProjectionMatrix();
		}
		post.setBoost(boostFx);

		// Keep the sun's 150 m shadow frustum snapped cleanly around the boat while driving
		if (driving) {
			atmosphere.setShadowFocus(
				boat.position.x - Math.sin(boat.heading) * 14,
				boat.position.z - Math.cos(boat.heading) * 14
			);
		}

		// Subtle refractive spray droplets accumulate on the lens at high planing speeds
		// and evaporate smoothly as you slow down or return to shore (reference still 16).
		const speedPace = driving ? Math.max(0, (Math.abs(boat.speed) - 6.5) / 7) : 0;
		const targetSpray = reducedMotion || docked ? 0 : Math.min(0.85, speedPace * 0.85);
		const sprayRate = targetSpray > sprayLevel ? 0.85 : 0.45;
		sprayLevel += (targetSpray - sprayLevel) * (1 - Math.exp(-dt * sprayRate));
		const lensWater = Math.max(sprayLevel, reducedMotion ? 0 : surfaced);
		post.setSpray(lensWater < 0.005 ? 0 : lensWater);

		audio.update(
			elapsed,
			{
				speed: boat.speed,
				// The engine runs while the boat takes itself home, too.
				driving: driving || boat.autopilot,
				throttle: boat.throttle,
				boost: boat.boost,
				drift: boat.drift,
			},
			{ rain: weather.rain, storm: weather.storm }
		);
		ripples.update(renderer, dt);
		wake.update(renderer, dt);
		boat.simulate(renderer, dt);
		terrain.update(renderer, elapsed);
		water.update(renderer);
		vegetation.cull(renderer, camera);
		post.render();

		// Dynamic resolution: ignore tab switches/GC spikes (>120 ms) and use larger
		// steps (0.15) with wider hysteresis so render targets aren't reallocated repeatedly.
		if (rawMs < 120) frameMs += (rawMs - frameMs) * 0.06;
		warmup -= dt;
		if (warmup > 0) {
			// Ignore initial pipeline warm-up seconds.
		} else if (frameMs > 23.5) {
			slowFor += dt;
			fastFor = 0;
		} else if (frameMs < 17.2) {
			fastFor += dt;
			slowFor = 0;
		} else {
			slowFor = Math.max(0, slowFor - dt * 0.5);
			fastFor = 0;
		}
		if (slowFor > 2.2 && resolutionScale > 0.55) {
			if (justRaised) raiseLocked = true;
			justRaised = false;
			resolutionScale = Math.max(0.55, resolutionScale - 0.15);
			slowFor = 0;
			resize();
		} else if (fastFor > 9 && resolutionScale < 1 && !raiseLocked) {
			resolutionScale = Math.min(1, resolutionScale + 0.15);
			justRaised = true;
			fastFor = 0;
			resize();
		} else if (fastFor > 16) {
			justRaised = false;
		}

		statsTimer += dt;
		if (statsTimer > 0.5 && options.onStats) {
			statsTimer = 0;
			options.onStats(frameMs, basePixelRatio() * resolutionScale);
		}
	};

	const onVisibility = () => {
		if (disposed) return;
		if (document.hidden) {
			renderer.setAnimationLoop(null);
		} else {
			last = performance.now();
			lastRenderAt = last - 20;
			renderer.setAnimationLoop(frame);
		}
	};
	document.addEventListener("visibilitychange", onVisibility);

	rig.update(0, 0);
	report(0.55);
	await breathe();
	// Build the pipelines ahead of the first frame, in slices with the page
	// let in between: compiled inside that frame, they froze it for seconds.
	try {
		await post.compileAsync();
	} catch (error) {
		// The first frame compiles whatever is left.
		console.warn("Lake precompile failed", error);
	}
	report(0.85);
	await breathe();
	lastRenderAt = performance.now() - 20;
	frame();
	report(0.9);
	if (!document.hidden && !disposed) renderer.setAnimationLoop(frame);
	// A slow device or a background tab should not hold the page hostage.
	await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 8000))]);
	settle = null;
	warmup = 2;

	return {
		setLight: (preset) => {
			lightFrom = light;
			lightTo = LIGHT_PRESETS[preset];
			lightName = preset;
			// Daylight switches them off: they are evening lights.
			if (preset !== "dusk") setBoatLights(false);
			lightT = 0;
		},
		setWater: (preset) => {
			waterFrom = waterSettings;
			waterTo = WATER_PRESETS[preset];
			waterT = 0;
		},
		setWeather: (preset) => weather.set(preset),
		setGrade: (preset) => {
			gradeFrom = gradeFrom + (gradeTo - gradeFrom) * gradeT;
			gradeTo = preset === "storm" ? 1 : 0;
			gradeT = 0;
		},
		setSound: (on) => audio.setEnabled(on),
		setMusic: (on) => audio.setMusic(on),
		setDriveInput: (throttle, helm) => boat.setInput(throttle, helm),
		setDriveAssist: (drift, boost) => boat.setAssist(drift, boost),
		setBoatLights,
		setBallast,
		setCollected: (ids) => {
			collected = ids;
			hotspots.setCollected(ids);
		},
		releaseHotspot: () => releaseHotspot(true),
		cue: (name) => audio.cue(name),
		setDriving: (on, held) => {
			if (!on) {
				releaseHotspot(false);
				rearm = null;
			}
			if (on && !driving) {
				hotspotsArmed = false;
				helmTakenAt.copy(boat.position);
			}
			driving = on;
			boat.setDriving(on, held);
			rig.setChase(on ? boat : null);
			if (!on) {
				ripples.setCenter(BANK_RIPPLE_CENTER.x, BANK_RIPPLE_CENTER.z);
				atmosphere.setShadowFocus(FOCUS.x, FOCUS.z - 12);
			}
		},
		dispose: () => {
			if (disposed) return;
			disposed = true;
			audio.dispose();
			boat.dispose();
			renderer.setAnimationLoop(null);
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("keydown", onLightsKey);
			window.removeEventListener("keydown", onBallastKey);
			canvas.removeEventListener("pointermove", onPointerMove);
			canvas.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("pointerup", onPointerUp);
			resizeObserver.disconnect();
			rig.dispose();
			post.dispose();
			wildlife.dispose();
			underwaterLife.dispose();
			weather.dispose();
			hotspots.dispose();
			screen.dispose();
			vegetation.dispose();
			assets.dispose();
			water.dispose();
			wake.dispose();
			ripples.dispose();
			terrain.dispose();
			noiseTexture.dispose();
			atmosphere.dispose();
			renderer.dispose();
		},
	};
};
