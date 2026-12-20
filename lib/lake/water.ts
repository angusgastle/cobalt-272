import {
	cameraFar,
	cameraNear,
	cameraPosition,
	cameraProjectionMatrix,
	cameraViewMatrix,
	cos,
	exp,
	Fn,
	float,
	getScreenPosition,
	If,
	lights,
	mix,
	output,
	perspectiveDepthToViewZ,
	positionLocal,
	positionPrevious,
	positionView,
	positionWorld,
	reflector,
	screenSize,
	screenUV,
	select,
	smoothstep,
	texture,
	uniform,
	vec2,
	vec3,
	vec4,
	viewportDepthTexture,
	viewportSharedTexture,
} from "three/tsl";
import {
	BufferAttribute,
	BufferGeometry,
	type Camera,
	Color,
	DataTexture,
	DoubleSide,
	LinearFilter,
	LinearMipmapLinearFilter,
	Mesh,
	MeshLambertNodeMaterial,
	NoColorSpace,
	RepeatWrapping,
	RGBAFormat,
	type Scene,
	UnsignedByteType,
	Vector2,
	Vector3,
	type WebGPURenderer,
} from "three/webgpu";
import { mulberry32 } from "./noise";
import { WATER_PRESETS, type WaterSettings } from "./presets";
import type { Ripples } from "./ripples";
import type { Atmosphere } from "./sky";
import type { FloatUniform, Vec2Node } from "./types";
import type { WakeSim } from "./wake-sim";
import { createWaveSpectrum } from "./wave-spectrum";

interface Wave {
	fx: number;
	fy: number;
	amp: number;
	phase: number;
}

/**
 * A tileable texture of wave slopes (dh/dx in R, dh/dy in G) built from
 * random sinusoids with whole-number frequencies, so it repeats cleanly.
 * The waves and the normalising peak are returned too, so the CPU can
 * evaluate the very same surface the shader draws (see `heightAt`).
 */
const createSlopeTexture = (size: number) => {
	const rand = mulberry32(7);
	const waves: Wave[] = [];
	while (waves.length < 30) {
		const f = 1 + rand() ** 1.6 * 15;
		const angle = rand() * Math.PI * 2;
		const fx = Math.round(Math.cos(angle) * f);
		const fy = Math.round(Math.sin(angle) * f);
		if (fx === 0 && fy === 0) continue;
		waves.push({ fx, fy, amp: 1 / Math.hypot(fx, fy) ** 1.15, phase: rand() * Math.PI * 2 });
	}

	const sx = new Float32Array(size * size);
	const sy = new Float32Array(size * size);
	let peak = 0;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			let dx = 0;
			let dy = 0;
			for (const w of waves) {
				const c = Math.cos(Math.PI * 2 * ((w.fx * x) / size + (w.fy * y) / size) + w.phase);
				dx += w.amp * w.fx * c;
				dy += w.amp * w.fy * c;
			}
			const i = y * size + x;
			sx[i] = dx;
			sy[i] = dy;
			peak = Math.max(peak, Math.abs(dx), Math.abs(dy));
		}
	}

	let sum = 0;
	for (let i = 0; i < size * size; i++) sum += (sx[i] / peak) ** 2 + (sy[i] / peak) ** 2;
	/** Root-mean-square slope of one component of the tile, as stored (-1..1). */
	const rms = Math.sqrt(sum / (2 * size * size));

	const data = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i++) {
		data[i * 4] = Math.round((sx[i] / peak) * 127.5 + 127.5);
		data[i * 4 + 1] = Math.round((sy[i] / peak) * 127.5 + 127.5);
		data[i * 4 + 2] = 128;
		data[i * 4 + 3] = 255;
	}

	const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = 8;
	tex.colorSpace = NoColorSpace;
	tex.needsUpdate = true;
	return { texture: tex, waves, peak, rms };
};

/** One layer of the slope tile: its size in metres, drift per second (tiles), and slope. */
interface Layer {
	metres: number;
	dx: number;
	dz: number;
	amount: number;
	/** Scaled by the wind gusts, like the chop in the shader. */
	gusty: boolean;
}

// The layers the boat feels. These mirror `swell` and `chop` in createWater;
// keep the two in step. The shader now draws the 0.83 m chop (CHOP[1]) as
// part of the live spectrum, which the CPU cannot sample; the boat keeps
// riding this drifting layer in its place, of the same size and strength. The finest chop (0.31 m and 0.13 m) is far shorter
// than the hull and averages out, so the boat ignores it.
const SWELL: Layer[] = [
	{ metres: 23, dx: 0.007, dz: -0.005, amount: 0.095, gusty: false },
	{ metres: 7.3, dx: -0.019, dz: 0.013, amount: 0.155, gusty: false },
];
const CHOP: Layer[] = [
	{ metres: 2.4, dx: 0.034, dz: 0.027, amount: 0.21, gusty: true },
	{ metres: 0.83, dx: -0.06, dz: 0.045, amount: 0.18, gusty: true },
];
const GUST = { metres: 140, dx: 0.004, dz: 0.0025 };
/** Width of the wind-chop spectrum's tile, metres. */
const CHOP_TILE = 6;

/**
 * Wind waves that travel at their true deep-water speed (omega^2 = g k),
 * unlike the tile layers, which only drift. They give the surface its
 * restless motion and are what keeps a moored boat bobbing. Heading is the
 * direction of travel in radians from +x toward +z; height is the crest
 * height in metres at full wind. Scaled by the gusts like the chop.
 */
const WIND_HEADING = 0.62;
const WIND_WAVES = [
	{ length: 6.5, height: 0.034, heading: -0.12, phase: 0.0 },
	{ length: 4.1, height: 0.028, heading: 0.06, phase: 1.7 },
	{ length: 2.7, height: 0.018, heading: 0.38, phase: 4.1 },
	{ length: 1.8, height: 0.011, heading: -0.42, phase: 2.6 },
].map((w) => {
	const k = (Math.PI * 2) / w.length;
	const angle = WIND_HEADING + w.heading;
	return { ...w, k, omega: Math.sqrt(9.81 * k), dx: Math.cos(angle), dz: Math.sin(angle) };
});

/**
 * The colour of the water's body seen from inside it: what fog under the
 * surface fades to, and what the surface mirrors outside Snell's window.
 * A sunlit lake, not the sea: olive-green and luminous, lighter than the
 * bed it hides (a deep teal here read as gloom at any depth).
 */
export const underwaterColor = (atmosphere: Atmosphere) =>
	vec3(0.06, 0.1, 0.055).mul(underwaterOptics.tint).mul(atmosphere.ambient.mul(1.3).add(0.12));

/**
 * Per-metre absorption under water (red, green, blue). Lake water loses blue
 * to dissolved organics nearly as fast as red, so what is left is yellow-green
 * rather than the sea's blue-teal. Clear enough that a sunlit bed ten metres
 * off still shows its caustics, as in a clean shallow lake.
 */
// (Blue was 0.26: with the yellower glow it turned the whole view one lime;
// a little more blue left reads as distance, cooler and deeper.)
export const UNDERWATER_ABSORPTION = [0.17, 0.06, 0.2] as const;

/**
 * How much brighter the whole view is under water than the same light above
 * it. The water's own glow is kept low and this lifts everything together,
 * so a sunlit bed stands brighter than the haze in front of it, as in a
 * shallow lake, instead of the haze outshining whatever it veils.
 */
export const UNDERWATER_GAIN = 2.35;

/** Per-metre rate at which the water's own glow veils what lies beyond. */
export const UNDERWATER_HAZE = 0.065;

/**
 * The water as seen from inside, for the water preset in use. The values
 * above are for "Green basin"; the others are taken from how their own
 * absorption and scatter differ from it, so "Clear" is clearer and cooler
 * below the surface as well as above it, and "Deep" darker and closer.
 */
export const underwaterOptics = {
	/** Per-metre absorption (red, green, blue). */
	absorption: uniform(new Vector3(...UNDERWATER_ABSORPTION)),
	/** Per-metre veiling by the water's own glow. */
	haze: uniform(UNDERWATER_HAZE),
	/** Colour and brightness of that glow, relative to the basin's. */
	tint: uniform(new Color(1, 1, 1)),
};

const setUnderwaterOptics = (s: WaterSettings) => {
	const base = WATER_PRESETS.basin;
	// Softened ratios: the presets are tuned for looking down into the
	// water from above, where differences read far smaller than from inside.
	const ratio = (i: number) => (s.absorption[i] / base.absorption[i]) ** 0.75;
	underwaterOptics.absorption.value.set(
		UNDERWATER_ABSORPTION[0] * ratio(0),
		UNDERWATER_ABSORPTION[1] * ratio(1),
		UNDERWATER_ABSORPTION[2] * ratio(2)
	);
	underwaterOptics.haze.value = UNDERWATER_HAZE * (s.absorption[1] / base.absorption[1]) ** 0.6;
	// The glow's hue from the scatter colour (each channel against green),
	// its strength from how much the water scatters at all.
	const hue = (i: number) =>
		(s.scatter[i] / s.scatter[1] / (base.scatter[i] / base.scatter[1])) ** 0.5;
	const strength = Math.min(1.1, (s.scatter[1] / base.scatter[1]) ** 0.5);
	underwaterOptics.tint.value.setRGB(hue(0) * strength, strength, hue(2) * strength);
};

/** What the world above looks like through Snell's window: greened and hazed. */
export const UNDERWATER_WINDOW_TINT = [0.74, 0.92, 0.55] as const;

export interface Water {
	mesh: Mesh;
	apply: (settings: WaterSettings) => void;
	/** Limit what the mirror image of the scene, as `camera` sees it, contains. */
	setReflectionLayer: (camera: Camera, layer: number) => void;
	/**
	 * Height of the wave surface above the still waterline at world (x, z),
	 * in metres, at `time` (the same clock as the shader's time node). This
	 * is the surface the shader shades, so a floating body can ride it.
	 */
	heightAt: (x: number, z: number, time: number) => number;
	/** 0.38..1.33: how hard the wind gusts at world (x, z), as the chop sees it. */
	windAt: (x: number, z: number, time: number) => number;
	/** 0..1: how far the camera is under the surface, which flips how it is drawn. */
	/**
	 * 0..1: how far under the surface the lens is, and where the horizon
	 * crosses the screen (0 at the top, 1 at the bottom), for the mirror
	 * the surface makes of the lake beneath it.
	 */
	setUnderwater: (amount: number, horizon?: number) => void;
	/** Advance the wind chop (a compute pass); once a frame, before drawing. */
	update: (renderer: WebGPURenderer) => void;
	dispose: () => void;
}

export const createWater = (
	scene: Scene,
	timeNode: FloatUniform,
	atmosphere: Atmosphere,
	ripples: Ripples,
	reflectionScale: number,
	/** More waves to add to the surface, as a slope at a world xz position. */
	extraSlope?: (xz: Vec2Node) => Vec2Node,
	/** The boat's wake: the surface is moved by it, and carries its foam. */
	wake?: WakeSim,
	/** More height to add to heightAt, matching extraSlope (a storm's swell). */
	extraHeight?: (x: number, z: number, time: number) => number,
	/** Cells per side of the wind-chop spectrum (a power of two). */
	chopCells = 256
): Water => {
	const { texture: slopeTexture, waves, peak, rms: tileRms } = createSlopeTexture(512);
	const spectrum = createWaveSpectrum(timeNode, {
		size: chopCells,
		metres: CHOP_TILE,
		windHeading: WIND_HEADING,
		windSpeed: 4.5,
		longest: 1.6,
		shortest: 0.05,
	});
	const absorption = uniform(new Color(0.64, 0.28, 0.76));
	const scatter = uniform(new Color(0.011, 0.029, 0.012));

	/** 0 above the surface, 1 with the camera under it. */
	const underwater = uniform(0);
	const horizon = uniform(0.5);
	const xz = positionWorld.xz;
	const toCamera = cameraPosition.sub(positionWorld);
	const dist = toCamera.length();
	const view = toCamera.normalize();

	// Four layers of the same slope tile at different sizes, speeds and
	// headings. Mipmaps flatten the far ones, which keeps the horizon calm.
	const layer = (metres: number, dx: number, dz: number, amount: number): Vec2Node =>
		texture(slopeTexture, xz.div(metres).add(vec2(timeNode.mul(dx), timeNode.mul(dz))))
			.rg.sub(0.5)
			.mul(2 * amount) as Vec2Node;

	const fromTable = (l: Layer) => layer(l.metres, l.dx, l.dz, l.amount);
	const swell = fromTable(SWELL[0]).add(fromTable(SWELL[1]));
	// Wind comes in gusts: slow-moving patches where the small waves stand
	// up, with slicker water between them.
	const gust = smoothstep(
		0.36,
		0.64,
		texture(
			slopeTexture,
			xz.div(GUST.metres).add(vec2(timeNode.mul(GUST.dx), timeNode.mul(GUST.dz)))
		).r
	);
	const wind = gust.mul(0.95).add(0.38);
	// The finer chop is a live wave spectrum (wave-spectrum.ts), at the
	// strength of the three drifting layers it replaced (0.83, 0.31 and
	// 0.13 m at 0.18, 0.13 and 0.085). It is read twice, the second copy
	// smaller and turned, so its 6 m tile does not show as a repeat. Turning
	// the lookup turns the slopes too, so they are turned back.
	const fineStrength = tileRms * Math.hypot(CHOP[1].amount, 0.13, 0.085);
	const turn = 0.83;
	const [tc, ts] = [Math.cos(turn), Math.sin(turn)];
	const fineA = texture(spectrum.texture, xz.div(CHOP_TILE)).rg;
	const fineB = texture(
		spectrum.texture,
		vec2(xz.x.mul(tc).sub(xz.y.mul(ts)), xz.x.mul(ts).add(xz.y.mul(tc))).div(CHOP_TILE * 0.62)
	).rg;
	const fine = fineA
		.mul(0.8)
		.add(vec2(fineB.x.mul(tc).add(fineB.y.mul(ts)), fineB.y.mul(tc).sub(fineB.x.mul(ts))).mul(0.6))
		.mul(fineStrength) as Vec2Node;
	const chop = fromTable(CHOP[0]).add(fine).mul(wind);
	// Travelling wind waves, each faded out before it is small enough on
	// screen to alias into stripes.
	let travelling: Vec2Node = vec2(0, 0) as Vec2Node;
	for (const w of WIND_WAVES) {
		const theta = xz.dot(vec2(w.dx, w.dz)).mul(w.k).sub(timeNode.mul(w.omega)).add(w.phase);
		const reach = smoothstep(w.length * 34, w.length * 9, dist);
		travelling = travelling.add(
			vec2(w.dx, w.dz).mul(
				cos(theta)
					.mul(w.height * w.k)
					.mul(reach)
			)
		) as Vec2Node;
	}
	const rippleSlope = ripples.slopeAt(xz).mul(1.75);
	const baseSlope = swell.add(chop).add(travelling.mul(wind)).add(rippleSlope);
	// Water churned by a passing hull is full of bubbles: milky, not clear.
	// Without this, refraction through the steep wake pulled the submerged
	// hull into view behind the transom as bright green streaks.
	// Only the steep, fresh churn right behind a hull: the gentler ripples a
	// wake leaves behind are clear water, and keying on them painted old
	// wakes as pale milky bands across the shallows.
	// The wake's own slope, as it stands: the surface is really that shape.
	const wakeSlope = wake ? wake.slopeAt(xz as Vec2Node) : (vec2(0, 0) as Vec2Node);
	const withWake = baseSlope.add(wakeSlope);
	// Its foam: white water on top, and bubbles carried under, which make
	// the water milky and pale long after the white has gone.
	const wakeFoam = wake ? wake.foamAt(xz as Vec2Node) : (vec2(0, 0) as Vec2Node);
	// Lace: the slope tile read at three sizes and folded, so its zero
	// crossings become a web of thin lines, as bubbles gather on real water.
	// (The water's shader is at its limit of sixteen textures; this reuses one.)
	const web = (metres: number, dx: number, dz: number) => {
		const tile = texture(
			slopeTexture,
			xz.div(metres).add(vec2(timeNode.mul(dx), timeNode.mul(dz)))
		);
		return float(1)
			.sub(tile.r.sub(0.5).abs().mul(3.4))
			.max(0)
			.mul(float(1).sub(tile.g.sub(0.5).abs().mul(1.6)).max(0));
	};
	// Mostly the two larger sizes: the finest breaks into specks that the
	// motion blur draws out into dashes behind a moving boat.
	const lace = web(4.3, 0.006, 0.004)
		.mul(0.5)
		.add(web(1.37, -0.011, 0.008).mul(0.42))
		.add(web(0.53, 0.014, -0.012).mul(0.08));
	const bubbly = smoothstep(0.03, 0.7, wakeFoam.y).mul(lace.mul(0.5).add(0.5));
	const foamEdge = float(0.86).sub(wakeFoam.x.mul(0.5));
	const whiteWater = smoothstep(foamEdge, foamEdge.add(0.34), lace).mul(
		smoothstep(0.0, 0.07, wakeFoam.x)
	);
	const slope = extraSlope ? withWake.add(extraSlope(xz as Vec2Node)) : withWake;

	const churned = smoothstep(0.3, 0.95, rippleSlope.length()).max(bubbly);

	const normal = vec3(slope.x.negate(), 1, slope.y.negate()).normalize();
	// What the mirror sees: the wake's ripples count for much less here.
	// At full strength their steep slopes dragged the sky's reflection down
	// into the dark reflection of the banks, leaving pale curved bands across
	// the water long after the boat had passed. Sun glints and refraction
	// still use the full slope, so the wake keeps catching the light.
	const mirrorSlope = slope.sub(rippleSlope.mul(0.65)).sub(wakeSlope.mul(0.3));
	const mirrorNormal = vec3(mirrorSlope.x.negate(), 1, mirrorSlope.y.negate()).normalize();
	// Looking along the surface, per-pixel normals alias into noise; lean
	// back toward "up" with distance for the Fresnel term only.
	const calm = smoothstep(25, 420, dist).mul(0.75);
	const fresnelNormal = mix(mirrorNormal, vec3(0, 1, 0), calm).normalize();
	const fresnel = float(1).sub(fresnelNormal.dot(view).max(0)).pow(5).mul(0.84).add(0.022);

	// What is behind the surface, bent by the waves.
	const sceneViewZ = (uv: Vec2Node) =>
		perspectiveDepthToViewZ(viewportDepthTexture(uv), cameraNear, cameraFar);
	const surfaceZ = positionView.z;
	const rayScale = positionView.length().div(surfaceZ.negate());
	const straightThickness = surfaceZ.sub(sceneViewZ(screenUV)).mul(rayScale).max(0);
	const bend = slope
		.sub(rippleSlope.mul(0.5))
		.mul(0.048)
		.mul(straightThickness.min(2.2))
		.div(dist.mul(0.12).add(1));
	const bentUV = screenUV.add(bend) as Vec2Node;
	const bentZ = sceneViewZ(bentUV);
	const bentIsUnderwater = bentZ.lessThan(surfaceZ);
	const backdropUV = select(bentIsUnderwater, bentUV, screenUV);
	const thickness = select(
		bentIsUnderwater,
		surfaceZ.sub(bentZ).mul(rayScale),
		straightThickness
	).max(0);
	const backdrop = viewportSharedTexture(backdropUV).rgb;
	const verticalDepth = thickness.mul(view.y.abs());

	// Beer-Lambert: red and blue die rapidly, leaving mossy olive shallows
	// that drop into ink-dark pine green in deep water (reference stills 21-27).
	const transmittance = absorption
		.mul(thickness)
		.negate()
		.exp()
		.mul(float(1).sub(churned.mul(0.92)));
	const sunlit = output.g
		.mul(Math.PI)
		.div(atmosphere.sunRadiance.g.mul(atmosphere.sunDirection.y).max(0.001))
		.clamp(0, 1);

	// Shoreline canopy/sky specular occlusion: right under the banks (verticalDepth < 0.75 m)
	// and in shadow, overhanging trees block open-sky specular reflection, turning coves dark and glassy.
	const bankOcclusion = smoothstep(0.0, 0.85, verticalDepth)
		.mul(0.45)
		.add(0.55)
		.mul(sunlit.mul(0.32).add(0.68));

	// Pale shoal glow in mid-lake shallow patches (reference stills 21, 27)
	const shoalMask = smoothstep(2.6, 0.55, verticalDepth).mul(smoothstep(16, 48, dist));

	const aeration = vec3(0.17, 0.27, 0.24)
		.mul(atmosphere.ambient.mul(0.5).add(atmosphere.sunRadiance.g.mul(0.012)))
		.mul(churned);
	const body = backdrop
		.mul(transmittance)
		.add(
			scatter
				.mul(atmosphere.ambient)
				.mul(0.95)
				.mul(sunlit.mul(0.55).add(0.45))
				.mul(float(1).sub(transmittance))
		)
		.add(
			vec3(0.06, 0.14, 0.08)
				.mul(atmosphere.ambient)
				.mul(shoalMask)
				.mul(sunlit.mul(0.5).add(0.5))
				.mul(0.32)
		)
		// Subsurface wave-face scatter looking sunward
		.add(
			vec3(0.09, 0.21, 0.07)
				.mul(atmosphere.sunRadiance)
				.mul(slope.dot(view.xz).max(0).mul(2.2).min(1))
				.mul(view.xz.dot(atmosphere.sunDirection.xz).negate().max(0))
				.mul(sunlit)
				.mul(float(1).sub(transmittance.g))
				.mul(0.032)
		)
		.add(aeration);

	// Mirror pass for sky, trees and mountains.
	const reflection = reflector({ resolutionScale: reflectionScale });
	reflection.target.rotateX(-Math.PI / 2);
	reflection.target.name = "water-reflector";
	scene.add(reflection.target);
	if (reflection.uvNode) {
		reflection.uvNode = (reflection.uvNode as Vec2Node)
			.add(mirrorSlope.mul(vec2(0.11, 0.34)).div(dist.mul(0.03).add(1)))
			.add(vec2(0, screenSize.y.reciprocal().mul(2.5 / reflectionScale)));
	}

	// Dual-lobe sun glitter (reference stills 01, 06, 16, 24, 25):
	//   Lobe 1: Tight micro-facet sparkles (negative mip bias so individual wave crests twinkle).
	//   Lobe 2: Cohesive blown-out anisotropic silver sun-path sheet formed by unresolved capillary
	//           facets tilted along the sun azimuth, feeding bloom naturally.
	const sparkleLayer = (metres: number, dx: number, dz: number, amount: number): Vec2Node =>
		texture(slopeTexture, xz.div(metres).add(vec2(timeNode.mul(dx), timeNode.mul(dz))))
			.bias(float(-2.1))
			.rg.sub(0.5)
			.mul(2 * amount) as Vec2Node;
	const sparkleSlope = slope
		.add(sparkleLayer(1.9, 0.05, -0.04, 0.135))
		.add(sparkleLayer(0.47, -0.08, 0.07, 0.105));
	const sparkleNormal = vec3(sparkleSlope.x.negate(), 1, sparkleSlope.y.negate()).normalize();
	const halfway = atmosphere.sunDirection.add(view).normalize();
	const ndoth = sparkleNormal.dot(halfway).max(0);
	const microShininess = mix(float(1650), float(190), smoothstep(3, 240, dist));
	const microGlitter = ndoth.pow(microShininess).mul(22);

	// Anisotropic broad sun-sheen lobe: adds a cohesive silver core down the sun path
	// while keeping individual wave facets crisp around the edges (reference stills 01, 06, 16).
	const sheenNormal = vec3(slope.x.negate().mul(1.25), 1, slope.y.negate().mul(0.72)).normalize();
	const sheenDot = sheenNormal.dot(halfway).max(0);
	const sheenPower = mix(float(160), float(44), smoothstep(6, 240, dist));
	const broadSheen = sheenDot
		.pow(sheenPower)
		.mul(mix(float(0.48), float(1.75), smoothstep(18, 195, dist)));

	// Water full of bubbles is matt: it scatters the sun instead of
	// flashing it back, so the wake does not sparkle the way clear water does.
	const aerated = smoothstep(0.05, 0.6, wakeFoam.y.max(wakeFoam.x)).mul(0.88).oneMinus();
	// The wake's own steep faces would each catch the tight sparkle whole
	// and throw a field of hard white flecks, like static, behind the boat.
	// The sparkle is many times brighter than white, so turning it down
	// leaves the flecks as they were: it has to go altogether there.
	// Broken water like that shows a soft sheen: it keeps some of the broad lobe.
	const broken = smoothstep(0.015, 0.12, wakeSlope.length()).oneMinus();
	const sunGlitter = atmosphere.sunRadiance
		.mul(microGlitter.mul(broken).add(broadSheen.mul(broken.mul(0.7).add(0.3))))
		.mul(sunlit)
		.mul(aerated);

	const foamNoise = texture(slopeTexture, xz.div(1.7).add(vec2(timeNode.mul(0.02), 0))).r;
	const foam = smoothstep(0.06, 0.0, verticalDepth.add(foamNoise.sub(0.5).mul(0.08)))
		.mul(smoothstep(0.45, 0.7, foamNoise))
		.mul(0.3)
		.mul(smoothstep(110, 25, dist));

	// Screen-space reflections for shoreline rocks, logs and reeds, gated to dist < 95 m!
	// Beyond 95 m the 7.5 m max ray reach is <1 pixel and the planar mirror is exact,
	// so skipping the 6-step depth raymarch saves 6 depth texture fetches + matrix transforms
	// on every mid/far-lake water pixel.
	const reflectedView = cameraViewMatrix.transformDirection(view.negate().reflect(mirrorNormal));
	const ssrResult = Fn(() => {
		const hitUV = vec2(screenUV).toVar();
		const hitWeight = float(0).toVar();
		If(dist.lessThan(95), () => {
			const steps = 6;
			for (let i = 0; i < steps; i++) {
				const reach = 0.4 * 1.8 ** i;
				const point = positionView.add(reflectedView.mul(reach));
				const at = getScreenPosition(point, cameraProjectionMatrix) as Vec2Node;
				const sceneZ = sceneViewZ(at);
				const inFrame = at.x
					.greaterThan(0.01)
					.and(at.x.lessThan(0.99))
					.and(at.y.greaterThan(0.01))
					.and(at.y.lessThan(0.99))
					.and(point.z.lessThan(0));
				const gap = sceneZ.sub(point.z);
				const found = inFrame.and(gap.greaterThan(0)).and(gap.lessThan(reach * 0.6 + 0.3));
				const first = found.and(hitWeight.lessThan(0.5));
				hitUV.assign(select(first, at, hitUV));
				hitWeight.assign(select(first, float(1), hitWeight));
			}
		});
		const distFade = smoothstep(95, 65, dist);
		const edgeFade = smoothstep(0.01, 0.12, hitUV.y)
			.mul(smoothstep(0.01, 0.08, hitUV.x.min(hitUV.x.oneMinus())))
			.mul(distFade);
		const traced = viewportSharedTexture(hitUV).rgb;
		return mix(reflection.rgb, traced, hitWeight.mul(edgeFade));
	})();

	const mirrored = ssrResult.min(vec3(2.4)).mul(bankOcclusion);
	const mirroredGrey = mirrored.dot(vec3(0.2126, 0.7152, 0.0722));
	const clear = mix(body, mix(mirrored, vec3(mirroredGrey), 0.48), fresnel)
		.add(sunGlitter)
		.add(atmosphere.sunRadiance.mul(foam).mul(0.24));
	// White water lies on top of all of that: matt, lit by sun and sky, in
	// shade where the surface is.
	const foamColour = vec3(0.92, 0.96, 0.95).mul(
		atmosphere.sunRadiance
			.mul(0.082)
			.mul(sunlit.mul(0.7).add(0.3))
			.add(atmosphere.ambient.mul(0.42))
	);
	const lit = mix(clear, foamColour, whiteWater.mul(0.82));

	const edge = smoothstep(0.0, 0.035, verticalDepth).max(smoothstep(18, 70, dist));

	const material = new MeshLambertNodeMaterial();
	material.colorNode = vec3(1);
	material.lightsNode = lights([atmosphere.sun]);
	material.fog = false;
	const surface = mix(viewportSharedTexture(screenUV).rgb, lit, edge);
	const fromAbove = mix(surface, atmosphere.fogColor, atmosphere.fogFactor);

	// ── Seen from below ──
	// Light from above gets through only inside Snell's window, a cone about
	// 48.6 degrees either side of straight up; outside it the surface is a
	// mirror of the dim water beneath. Waves bend the window hard.
	const cosUp = view.dot(normal.negate()).max(0);
	const snell = smoothstep(0.6, 0.74, cosUp);
	const aboveScene = viewportSharedTexture(screenUV.add(slope.mul(0.11))).rgb;
	const murk = underwaterColor(atmosphere);
	// The window's rim scatters a bright ring; everything outside is murk
	// with a faint shimmer where the waves catch the light.
	const rim = smoothstep(0.56, 0.66, cosUp)
		.mul(smoothstep(0.8, 0.66, cosUp))
		.mul(0.6);
	const shimmer = slope.length().mul(2.2).min(1).mul(0.35).add(0.75);
	// Outside the window the surface is a mirror, and what it mirrors is
	// the lake below: the hull, the bed, the fish, upside down and dimmed by
	// the water the light crossed to get there. A flat mirror's image is the
	// view below the horizon turned over about it, which is all that is
	// taken here, shaken by the waves.
	const mirrorUV = vec2(screenUV.x, horizon.mul(2).sub(screenUV.y)).add(
		slope.mul(0.05)
	) as Vec2Node;
	const mirrorReach = sceneViewZ(mirrorUV).negate().max(0);
	// The water below, as the mirror shows it where nothing solid is: the
	// lake looking down, a little darker than looking across (post.ts
	// matches this at the horizon, so the two meet without a seam).
	const murkBelow = murk.mul(vec3(0.85, 0.88, 0.7));
	const sunkImage = mix(
		murkBelow,
		viewportSharedTexture(mirrorUV).rgb.mul(
			exp(mirrorReach.mul(underwaterOptics.absorption.negate()))
		),
		exp(mirrorReach.mul(underwaterOptics.haze.negate()))
	);
	// It fades out toward the foot of the frame, where there is no more
	// lake below to mirror, and at the sides.
	const mirrorSeen = smoothstep(horizon, horizon.add(0.04), mirrorUV.y)
		.mul(smoothstep(0.99, 0.62, mirrorUV.y))
		.mul(smoothstep(0.0, 0.04, mirrorUV.x))
		.mul(smoothstep(1.0, 0.96, mirrorUV.x));
	const fromBelow = mix(
		mix(murkBelow.mul(shimmer), sunkImage, mirrorSeen.mul(0.62)),
		// Greened and washed pale by the water it comes through (post.ts
		// does the same where the surface is nearer than the near plane).
		mix(aboveScene, vec3(aboveScene.dot(vec3(0.2126, 0.7152, 0.0722))), 0.55)
			.mul(vec3(...UNDERWATER_WINDOW_TINT))
			.add(murk.mul(1.2)),
		snell
	).add(murk.mul(rim).mul(3));
	material.outputNode = vec4(mix(fromAbove, fromBelow, underwater), 1);
	material.side = DoubleSide;
	material.transparent = true;
	material.depthWrite = true;

	// The lake is one sheet: a fine grid over the wake's window, which the
	// wake's height moves, and beyond it a few rows of ever larger quads out
	// to the far shore. The grid travels with the window in steps of its own
	// spacing, so a wave is always cut at the same places and does not swim.
	const SEGMENTS = wake ? Math.round(wake.cells * 0.625) : 1;
	const spacing = wake ? wake.size / SEGMENTS : 7000;
	const lines: number[] = [];
	if (wake) {
		const inner = SEGMENTS - 2;
		for (let i = 0; i <= inner; i++) lines.push((i - inner / 2) * spacing);
		for (let step = spacing * 2; lines[lines.length - 1] < 3500; step *= 2) {
			lines.push(lines[lines.length - 1] + step);
			lines.unshift(lines[0] - step);
		}
	} else {
		lines.push(-3500, 3500);
	}
	const side = lines.length;
	const positions = new Float32Array(side * side * 3);
	for (let j = 0; j < side; j++) {
		for (let i = 0; i < side; i++) {
			positions[(j * side + i) * 3] = lines[i];
			positions[(j * side + i) * 3 + 2] = lines[j];
		}
	}
	const indices = new Uint32Array((side - 1) * (side - 1) * 6);
	let at = 0;
	for (let j = 0; j < side - 1; j++) {
		for (let i = 0; i < side - 1; i++) {
			const a = j * side + i;
			indices.set([a, a + side, a + 1, a + 1, a + side, a + side + 1], at);
			at += 6;
		}
	}
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(positions, 3));
	geometry.setAttribute("normal", new BufferAttribute(new Float32Array(side * side * 3), 3));
	for (let i = 0; i < side * side; i++) geometry.attributes.normal.setY(i, 1);
	geometry.setIndex(new BufferAttribute(indices, 1));
	const gridCentre = uniform(new Vector2(0, 0));
	if (wake) {
		const placed = positionLocal.xz.add(gridCentre);
		material.positionNode = Fn(() => {
			const surface = vec3(placed.x, wake.heightNode(placed as Vec2Node), placed.y);
			// The grid slides along under the camera, but the water it draws
			// stays put: for the motion vectors, last frame's position is this
			// one's. Left alone it is the bare grid about the origin, and the
			// whole lake smears toward wherever the grid has moved to.
			positionPrevious.assign(surface);
			return surface;
		})();
	}
	const mesh = new Mesh(geometry, material);
	mesh.name = "water";
	mesh.frustumCulled = false;
	mesh.receiveShadow = true;
	mesh.renderOrder = 10;

	// CPU copy of the surface. A layer's slope is `amount * sx / peak`, where
	// sx is the derivative of sum(amp * sin(theta)) over one tile divided by
	// 2 pi; integrating back gives the height. The gust mask is the red
	// channel of the slope tile, smoothstepped as in the shader.
	const TWO_PI = Math.PI * 2;
	const layerHeight = (layer: Layer, x: number, z: number, time: number) => {
		const u = x / layer.metres + time * layer.dx;
		const v = z / layer.metres + time * layer.dz;
		let h = 0;
		for (const w of waves) h += w.amp * Math.sin(TWO_PI * (w.fx * u + w.fy * v) + w.phase);
		return (h * layer.amount * layer.metres) / (TWO_PI * peak);
	};
	const windAt = (x: number, z: number, time: number) => {
		const u = x / GUST.metres + time * GUST.dx;
		const v = z / GUST.metres + time * GUST.dz;
		let r = 0;
		for (const w of waves) r += w.amp * w.fx * Math.cos(TWO_PI * (w.fx * u + w.fy * v) + w.phase);
		const t = Math.min(1, Math.max(0, (r / peak / 2 + 0.5 - 0.36) / 0.28));
		return t * t * (3 - 2 * t) * 0.95 + 0.38;
	};
	const heightAt = (x: number, z: number, time: number) => {
		let h = 0;
		for (const layer of SWELL) h += layerHeight(layer, x, z, time);
		let chop = 0;
		for (const layer of CHOP) chop += layerHeight(layer, x, z, time);
		for (const w of WIND_WAVES) {
			chop += w.height * Math.sin((x * w.dx + z * w.dz) * w.k - time * w.omega + w.phase);
		}
		return h + chop * windAt(x, z, time) + (extraHeight ? extraHeight(x, z, time) : 0);
	};

	return {
		mesh,
		heightAt,
		windAt,
		update: (renderer) => {
			spectrum.update(renderer);
			if (wake) {
				gridCentre.value.set(
					Math.round((wake.origin.value.x + wake.size / 2) / spacing) * spacing,
					Math.round((wake.origin.value.y + wake.size / 2) / spacing) * spacing
				);
			}
		},
		setUnderwater: (amount, horizonAt = 0.5) => {
			underwater.value = amount;
			horizon.value = horizonAt;
		},
		apply: (s) => {
			absorption.value.setRGB(s.absorption[0], s.absorption[1], s.absorption[2]);
			scatter.value.setRGB(s.scatter[0], s.scatter[1], s.scatter[2]);
			setUnderwaterOptics(s);
		},
		setReflectionLayer: (camera, layer) => {
			reflection.reflector.getVirtualCamera(camera).layers.set(layer);
		},
		dispose: () => {
			spectrum.dispose();
			scene.remove(reflection.target);
			geometry.dispose();
			material.dispose();
			slopeTexture.dispose();
		},
	};
};
