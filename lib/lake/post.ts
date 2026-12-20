import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { godrays } from "three/addons/tsl/display/GodraysNode.js";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { lensflare } from "three/addons/tsl/display/LensflareNode.js";
import { lensDirt } from "three/addons/tsl/display/lensDirt.js";
import { traa } from "three/addons/tsl/display/TRAANode.js";
import {
	atan,
	cameraFar,
	cameraNear,
	cameraProjectionMatrixInverse,
	cameraWorldMatrix,
	convertToTexture,
	exp,
	Fn,
	float,
	If,
	int,
	Loop,
	mix,
	mrt,
	output,
	pass,
	perspectiveDepthToViewZ,
	renderOutput,
	screenSize,
	screenUV,
	sin,
	smoothstep,
	texture,
	uniform,
	uv,
	vec2,
	vec3,
	vec4,
	velocity,
} from "three/tsl";
import {
	CanvasTexture,
	DataTexture,
	LinearFilter,
	NoColorSpace,
	type Node,
	type PerspectiveCamera,
	RenderPipeline,
	RepeatWrapping,
	RGBAFormat,
	type Scene,
	type Texture,
	type TextureNode,
	UnsignedByteType,
	Vector3,
	type WebGPURenderer,
} from "three/webgpu";
import { mulberry32 } from "./noise";
import type { Atmosphere } from "./sky";
import {
	UNDERWATER_GAIN,
	UNDERWATER_WINDOW_TINT,
	underwaterColor,
	underwaterOptics,
} from "./water";

type Vec4Node = Node<"vec4">;

/** Smudges and specks on the front of the lens, lit up only by bright light. */
const createLensDirtTexture = () => {
	const size = 512;
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("2D canvas is not available");
	context.fillStyle = "#000";
	context.fillRect(0, 0, size, size);
	const rand = mulberry32(88);
	for (let i = 0; i < 90; i++) {
		const x = rand() * size;
		const y = rand() * size;
		const radius = 4 + rand() ** 2.5 * 70;
		const strength = 0.04 + rand() * 0.16;
		const spot = context.createRadialGradient(x, y, 0, x, y, radius);
		spot.addColorStop(0, `rgba(255, 250, 240, ${strength})`);
		spot.addColorStop(0.7, `rgba(255, 250, 240, ${strength * 0.6})`);
		spot.addColorStop(1, "rgba(255, 250, 240, 0)");
		context.fillStyle = spot;
		context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
	}
	return new CanvasTexture(canvas);
};

/**
 * Tileable normal/mask map of refractive water droplets on the camera glass
 * (reference stills 12-16): R = normal.x, G = normal.y, B = specular rim, A = drop mask.
 */
const createLensDropletTexture = () => {
	const size = 256;
	const data = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i++) {
		data[i * 4] = 128;
		data[i * 4 + 1] = 128;
		data[i * 4 + 2] = 0;
		data[i * 4 + 3] = 0;
	}
	const rand = mulberry32(419);
	const drops: Array<{ cx: number; cy: number; rx: number; ry: number; weight: number }> = [];
	for (let i = 0; i < 22; i++) {
		const r = (0.018 + rand() ** 2.1 * 0.055) * size;
		drops.push({
			cx: (0.08 + rand() * 0.84) * size,
			cy: (0.08 + rand() * 0.84) * size,
			rx: r * (0.9 + rand() * 0.25),
			ry: r * (1.0 + rand() * 0.35), // slightly gravity-elongated
			weight: 0.55 + rand() * 0.45,
		});
	}

	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			let nx = 0;
			let ny = 0;
			let rim = 0;
			let mask = 0;
			for (const d of drops) {
				const dx = (x - d.cx) / d.rx;
				const dy = (y - d.cy) / d.ry;
				const r2 = dx * dx + dy * dy;
				if (r2 >= 1) continue;
				const r = Math.sqrt(r2);
				const dome = Math.sqrt(Math.max(0, 1 - r2));
				const edge = Math.max(0, 1 - (1 - r) * 6.5);
				const w = (1 - Math.max(0, (r - 0.82) / 0.18)) * d.weight;
				if (w > mask) {
					nx = -dx * (0.65 + 0.35 * (1 - dome));
					ny = dy * (0.65 + 0.35 * (1 - dome));
					rim = edge * edge * w;
					mask = w;
				}
			}
			const idx = (y * size + x) * 4;
			data[idx] = Math.round(Math.max(0, Math.min(255, nx * 127.5 + 127.5)));
			data[idx + 1] = Math.round(Math.max(0, Math.min(255, ny * 127.5 + 127.5)));
			data[idx + 2] = Math.round(Math.max(0, Math.min(255, rim * 255)));
			data[idx + 3] = Math.round(Math.max(0, Math.min(255, mask * 255)));
		}
	}

	const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.colorSpace = NoColorSpace;
	tex.needsUpdate = true;
	return tex;
};

/**
 * Velocity-gated shutter motion blur: skips the 7 extra texture taps per pixel
 * whenever a pixel's screen-space motion is sub-pixel (< ~0.45 px), saving
 * memory bandwidth during calm viewing while giving pan and speed blur during
 * fast camera drags and boat runs.
 *
 * Taps that land on something moving much less than this pixel (the boat,
 * which the camera follows, against the water rushing past) are left out:
 * averaging them in smeared a ghost of the hull out over the water.
 */
/** The longest motion streak, as a fraction of the screen. */
const MAX_BLUR = 0.02;
const gatedMotionBlur = (
	inputTex: ReturnType<typeof convertToTexture>,
	motionTex: TextureNode<"vec4">,
	strength: Node<"float">
) =>
	Fn(() => {
		const uvs = uv();
		const raw = motionTex.sample(uvs).rg.mul(strength);
		// No longer than about 2% of the screen: in a hard turn the whole
		// frame moves fast, and an uncapped streak blurred everything.
		const reach = raw.length();
		const vel = raw.mul(reach.min(MAX_BLUR).div(reach.max(0.00001)));
		const sum = inputTex.sample(uvs).toVar();
		const weight = float(1).toVar();
		const speedSq = vel.dot(vel);

		If(speedSq.greaterThan(0.0000018), () => {
			const speed = reach;
			// Each pixel starts its taps at a different point along the streak,
			// which turns the stepped copies of bright glints into fine grain.
			const jitter = uvs.mul(screenSize).dot(vec2(12.9898, 78.233)).sin().mul(43758.5453).fract();
			const taps = 7;
			Loop({ start: int(0), end: int(taps), type: "int", condition: "<" }, ({ i }) => {
				const at = uvs.add(vel.mul(float(i).add(jitter).div(taps).sub(0.5)));
				const tapSpeed = motionTex.sample(at).rg.mul(strength).length();
				const w = smoothstep(0.25, 0.65, tapSpeed.div(speed));
				sum.addAssign(inputTex.sample(at).mul(w));
				weight.addAssign(w);
			});
		});

		return sum.div(weight);
	})();

/**
 * A light unsharp mask after the temporal anti-aliasing, which otherwise
 * leaves the whole frame slightly soft.
 */
const sharpen = (inputTex: ReturnType<typeof convertToTexture>, amount: number) =>
	Fn(() => {
		const uvs = uv();
		const px = vec2(1).div(screenSize);
		const centre = inputTex.sample(uvs);
		const around = inputTex
			.sample(uvs.add(vec2(px.x, 0)))
			.add(inputTex.sample(uvs.sub(vec2(px.x, 0))))
			.add(inputTex.sample(uvs.add(vec2(0, px.y))))
			.add(inputTex.sample(uvs.sub(vec2(0, px.y))));
		return centre.add(centre.mul(4).sub(around).mul(amount)).max(0);
	})();

/**
 * Speed lines for the boost: a zoom blur that leaves the middle of the frame
 * (where the boat sits) sharp and smears the edges outward. Costs nothing
 * while the boost is off.
 */
const rushBlur = Fn(
	([inputTex, base, amount]: [ReturnType<typeof convertToTexture>, Vec4Node, Node<"float">]) => {
		const uvs = uv();
		const result = base.toVar();

		If(amount.greaterThan(0.01), () => {
			const fromCentre = uvs.sub(0.5);
			const edge = smoothstep(0.1, 0.66, fromCentre.length());
			const reach = fromCentre.mul(edge).mul(amount).mul(0.07);
			// Each pixel starts its taps at a different depth, which turns the
			// stepped ghosts of a short tap count into fine grain.
			const jitter = uvs.mul(screenSize).dot(vec2(12.9898, 78.233)).sin().mul(43758.5453).fract();
			const taps = float(9);
			const sum = result.toVar();
			Loop({ start: int(0), end: int(9), type: "int", condition: "<" }, ({ i }) => {
				sum.addAssign(inputTex.sample(uvs.sub(reach.mul(float(i).add(jitter).div(taps)))));
			});
			result.assign(mix(result, sum.div(taps.add(1)), edge.mul(amount).min(1)));
		});

		return result;
	}
);

export interface Post {
	/** 0 = Natural ACES grade, 1 = Storm Film grade (reference target default). */
	setStormGrade: (amount: number) => void;
	/** 0..1 intensity of refractive spray droplets on the lens (active when driving at speed). */
	setSpray: (amount: number) => void;
	/** 0..1 boost: longer shutter blur and speed lines toward the frame edges. */
	setBoost: (amount: number) => void;
	/**
	 * 0..1: how far the camera is under the surface; `time` drives the light
	 * shafts, `depth` is how many metres the lens is under the still lake, and
	 * `horizon` is where the horizon crosses the screen (0 top, 1 bottom).
	 */
	setUnderwater: (amount: number, time: number, depth?: number, horizon?: number) => void;
	render: () => void;
	/** Builds the scene pass's pipelines ahead of the first frame, yielding as it goes. */
	compileAsync: () => Promise<void>;
	dispose: () => void;
}

/**
 * Scene pass, half-res GTAO, TRAA-smoothed light shafts, selective sun-glare bloom,
 * velocity-gated motion blur, lens flare/dirt, refractive spray droplets,
 * ACES tone mapping, "Storm Film" color grading, soft vignette, and film grain.
 */
export const createPost = (
	renderer: WebGPURenderer,
	scene: Scene,
	camera: PerspectiveCamera,
	atmosphere: Atmosphere,
	grainAmount: number,
	ambientOcclusion: boolean,
	lightShafts: boolean,
	lens: boolean,
	blurMotion: boolean,
	/** A tiling noise, to break up the light shafts under water. */
	noiseTexture?: Texture
): Post => {
	const pipeline = new RenderPipeline(renderer);
	const stormAmount = uniform(1);
	const sprayAmount = uniform(0);
	const boostAmount = uniform(0);
	// A shorter shutter: the long one smeared the whole frame while driving.
	const shutter = uniform(0.5);
	pipeline.outputColorTransform = false;

	const scenePass = lens ? pass(scene, camera, { samples: 0 }) : pass(scene, camera);
	if (lens) scenePass.setMRT(mrt({ output, velocity }));
	const color = scenePass.getTextureNode("output");
	// Slightly lower threshold (5.2) + wider radius (0.68) so the dual-lobe
	// silver sun-glare sheet blooms cohesively without washing out clouds.
	// The threshold sits above a sunlit white hull (which otherwise wore a
	// halo) and below the sun's glints on the water, which are far brighter.
	const glow = bloom(color.min(42), 0.18, 0.68, 8.5);

	let shaded = color.rgb;
	let occlusion: ReturnType<typeof ao> | null = null;
	if (ambientOcclusion) {
		occlusion = ao(scenePass.getTextureNode("depth"), null as unknown as Node, camera);
		occlusion.resolutionScale = 0.5;
		occlusion.radius.value = 0.65;
		occlusion.scale.value = 0.88;
		occlusion.samples.value = 6;
		shaded = shaded.mul(occlusion.getTextureNode().r);
	}

	// Light shafts: 13 steps (down from 22) because TRAANode temporally integrates
	// the interleaved gradient noise across frames cleanly at ~40% lower GPU cost.
	let shafts: ReturnType<typeof godrays> | null = null;
	if (lightShafts) {
		shafts = godrays(scenePass.getTextureNode("depth"), camera, atmosphere.sun);
		shafts.raymarchSteps.value = 13;
		shafts.resolutionScale = 0.33;
		shafts.density.value = 0.58;
		shafts.maxDensity.value = 0.42;
		shafts.distanceAttenuation.value = 1.15;
		shaded = shaded.add(
			atmosphere.fogColor.mul(atmosphere.sunRadiance.g.mul(0.03)).mul(shafts.getTextureNode().r)
		);
	}

	// ── Under the surface ──
	// Red dies within a few metres, then everything fades into green murk;
	// shafts of sunlight fan down from where the sun sits, brightest looking
	// toward it and strongest over long paths through the water.
	const underwater = uniform(0);
	const underTime = uniform(0);
	const underDepth = uniform(1);
	const underHorizon = uniform(0.5);
	const shaftAxis = uniform(new Vector3(0, 1, 0));
	const shaftU = uniform(new Vector3(1, 0, 0));
	const shaftV = uniform(new Vector3(0, 0, 1));
	{
		const viewDistance = scenePass.getViewZNode().negate().max(0);
		const murk = underwaterColor(atmosphere);
		const absorption = underwaterOptics.absorption;
		// World direction of this pixel's ray.
		const clip = vec4(screenUV.x.mul(2).sub(1), screenUV.y.oneMinus().mul(2).sub(1), 1, 1);
		const viewRay = cameraProjectionMatrixInverse.mul(clip);
		const viewDir = viewRay.xyz.div(viewRay.w).normalize();
		const ray = cameraWorldMatrix.mul(vec4(viewDir, 0)).xyz.normalize();
		// The water's own colour is not one colour: bright and green toward
		// the light overhead, darker looking down, and dimmer all round the
		// deeper the lens goes.
		// Looking down it falls away to a dark teal, so the frame has depth
		// rather than one even green (it read as a single flat lime).
		const depthDim = exp(underDepth.max(0).mul(-0.22)).mul(0.72).add(0.42);
		const bodyToward = (up: Node<"float">) =>
			murk
				.mul(mix(vec3(0.3, 0.42, 0.4), vec3(1.75, 1.72, 1.3), smoothstep(-0.8, 0.85, up).pow(1.3)))
				.mul(depthDim);
		const body = bodyToward(ray.y);
		// The underside of the surface, outside the window, mirrors the water
		// below: the colour of the lake looking as far down as this ray looks
		// up. At the horizon the two meet, so there is no seam there.
		const bodyBelow = bodyToward(ray.y.negate());
		// Just under the surface, the water overhead is nearer than the
		// camera's near plane and is never drawn: the world above showed
		// through the gap, undimmed, over a band of surface further off. So
		// wherever a ray leaves the lake before it reaches what was drawn,
		// the surface is put back here, as water.ts shades it from below:
		// the world above inside Snell's window, a mirror of the murk outside.
		const rayLength = viewDistance.div(viewDir.z.negate().max(1e-3));
		const toSurface = underDepth.div(ray.y.max(1e-4));
		const throughSurface = smoothstep(
			toSurface.mul(1.02).add(0.02),
			toSurface.mul(1.06).add(0.06),
			rayLength
		).mul(smoothstep(0.0, 0.004, ray.y));
		const window = smoothstep(0.6, 0.74, ray.y);
		// Outside the window it mirrors the lake below, as in water.ts.
		const mirrorUV = vec2(screenUV.x, underHorizon.mul(2).sub(screenUV.y));
		const mirrorReach = perspectiveDepthToViewZ(
			scenePass.getTextureNode("depth").sample(mirrorUV).r,
			cameraNear,
			cameraFar
		)
			.negate()
			.max(0);
		const mirrored = mix(
			bodyBelow,
			color.sample(mirrorUV).rgb.mul(exp(mirrorReach.mul(absorption.negate()))),
			exp(mirrorReach.mul(underwaterOptics.haze.negate()))
		);
		const mirrorSeen = smoothstep(underHorizon, underHorizon.add(0.04), mirrorUV.y).mul(
			smoothstep(0.99, 0.62, mirrorUV.y)
		);
		const mirror = mix(bodyBelow, mirrored, mirrorSeen.mul(0.62));
		const overhead = mix(
			mirror,
			mix(shaded, vec3(shaded.dot(vec3(0.2126, 0.7152, 0.0722))), 0.55)
				.mul(vec3(...UNDERWATER_WINDOW_TINT))
				.add(murk.mul(1.2)),
			window
		);
		const seen = mix(shaded, overhead, throughSurface);
		const distance = mix(viewDistance, toSurface.min(viewDistance), throughSurface);
		// Sunlight crossed the water twice before it got here: down from the
		// surface to whatever it lit, then across to the lens. The way down is
		// what turns a sandy bed yellow-olive a few metres under, and keeps
		// the near bed from reading white and milky.
		const litDepth = underDepth
			.sub(ray.y.mul(rayLength))
			.max(0)
			.min(30)
			.mul(throughSurface.oneMinus());
		const absorbed = seen.mul(exp(distance.add(litDepth.mul(0.85)).mul(absorption.negate())));
		const haze = float(1).sub(exp(distance.mul(underwaterOptics.haze.negate())));
		const toward = ray.dot(shaftAxis);
		const across = ray.sub(shaftAxis.mul(toward));
		const angle = atan(across.dot(shaftU), across.dot(shaftV));
		// Shafts are not clean fans: the waves that make them break each one
		// up along its length and set it flickering as they pass over, so
		// the pattern is shaken by a noise that drifts down the beams, and
		// its edges are left soft.
		const around = angle.div(Math.PI * 2);
		const broken = noiseTexture
			? texture(
					noiseTexture,
					vec2(around.mul(9).add(underTime.mul(0.006)), toward.mul(0.9).sub(underTime.mul(0.022)))
				).r
			: float(0.5);
		const passing = noiseTexture
			? texture(noiseTexture, vec2(around.mul(11).sub(underTime.mul(0.011)), underTime.mul(0.037)))
					.g.mul(0.8)
					.add(0.5)
			: float(1);
		// Many thin beams, not a few broad ones: a lake's shafts are fine
		// threads of light, each only as wide as the wave that focused it.
		const beams = smoothstep(
			0.58,
			0.97,
			sin(angle.mul(29).add(underTime.mul(0.23)))
				.mul(0.25)
				.add(sin(angle.mul(47).sub(underTime.mul(0.31)).add(1.7)).mul(0.15))
				.add(sin(angle.mul(83).add(underTime.mul(0.17)).add(0.4)).mul(0.1))
				.add(0.5)
				.add(broken.sub(0.5).mul(0.55))
		).mul(passing);
		// The light in a shaft is scattered out of it as it goes down, so a
		// shaft is brightest just under the surface and gone a few metres
		// below. Looking down, the path runs through the dim lower water; a
		// shaft judged only by the length of the path ended in a bright blob
		// wherever it met the bed (the "pillars").
		const shallowness = smoothstep(-0.55, 0.45, ray.y);
		const shafts = beams
			.mul(smoothstep(-0.35, 0.85, toward))
			.mul(float(1).sub(exp(distance.min(18).mul(-0.09))))
			.mul(shallowness)
			.mul(atmosphere.sunRadiance.g.mul(0.05).add(0.2));
		// Light scattered toward the lens from the water in front of anything
		// lifts even the nearest shadow: nothing under a sunlit lake is black.
		const lifted = absorbed.add(body.mul(0.12));
		const under = mix(lifted, body, haze).add(vec3(0.8, 0.9, 0.55).mul(murk).mul(shafts).mul(3.4));
		shaded = mix(shaded, under.mul(UNDERWATER_GAIN), underwater);
	}

	let image: Vec4Node = vec4(shaded, 1);
	let extras: Vec4Node = glow as unknown as Vec4Node;
	const disposables: { dispose: () => void }[] = [];

	const dropletTexture = createLensDropletTexture();
	disposables.push(dropletTexture);

	if (lens) {
		const motion = scenePass.getTextureNode("velocity");
		const steady = traa(image, scenePass.getTextureNode("depth"), motion, camera);
		disposables.push(steady);

		const steadyTex = convertToTexture(sharpen(convertToTexture(steady), 0.32));
		let postLens: Vec4Node = blurMotion
			? (rushBlur(
					steadyTex,
					gatedMotionBlur(steadyTex, motion, shutter) as unknown as Vec4Node,
					boostAmount
				) as unknown as Vec4Node)
			: (steadyTex as unknown as Vec4Node);

		// Refractive spray droplets on the lens when driving fast through chop (reference still 16).
		// Blend smoothly in and skip offset refraction when sprayAmount is zero.
		const aspect = screenSize.x.div(screenSize.y);
		const dropUv = vec2(screenUV.x.mul(aspect).mul(0.95), screenUV.y.mul(0.95));
		const dropSample = texture(dropletTexture, dropUv);
		const dropWeight = dropSample.a.mul(sprayAmount).mul(0.65);
		const refractedUv = screenUV.add(dropSample.rg.sub(0.5).mul(2).mul(0.016).mul(dropWeight));
		const dropRefracted = steadyTex.sample(refractedUv);
		const dropRim = dropSample.b.mul(sprayAmount).mul(0.14);
		postLens = mix(postLens, dropRefracted.add(vec4(dropRim, dropRim, dropRim, 0)), dropWeight);

		image = postLens;

		const flare = lensflare(glow, {
			ghostTint: vec3(0.88, 0.96, 0.88),
			threshold: float(0.6),
			ghostSamples: float(3),
			ghostSpacing: float(0.3),
			ghostAttenuationFactor: float(30),
			downSampleRatio: 4,
		});
		disposables.push(flare);
		const dirtTexture = createLensDirtTexture();
		disposables.push(dirtTexture);
		extras = glow
			.add(flare.getTextureNode().mul(0.32))
			.add(lensDirt(glow, texture(dirtTexture), 2.1));
	}

	const display = renderOutput(image.add(extras));

	// "Storm Film" colour grade (matching reference UI `Grade: Storm film`):
	//   - Tames radioactive CG greens toward muted sage/olive-pine
	//   - Lifts deepest shadows slightly toward cool slate mist while keeping deep-water contrast rich
	//   - Soft S-curve highlight shoulder for cinematic silver water glare
	const rawRgb = display.rgb;
	const luma = rawRgb.dot(vec3(0.2126, 0.7152, 0.0722));
	const greenExcess = rawRgb.g.sub(rawRgb.r.add(rawRgb.b).mul(0.5)).max(0);
	// Selectively desaturate vivid mid-greens more than neutral highlights/whites
	// Under the surface the green is the subject, not a CG cast: keep most of it.
	const desatMix = float(0.24)
		.add(greenExcess.mul(0.55))
		.clamp(0, 0.48)
		.mul(underwater.mul(-0.55).add(1));
	const muted = mix(rawRgb, vec3(luma), desatMix);
	// Subtle cool-slate shadow tint & warm-silver highlight balance
	const shadowMask = float(1).sub(smoothstep(0.0, 0.38, luma));
	const midMask = smoothstep(0.05, 0.45, luma).mul(float(1).sub(smoothstep(0.55, 0.95, luma)));
	const stormRgb = muted
		.mul(vec3(0.96, 0.985, 1.02))
		.add(vec3(0.011, 0.016, 0.022).mul(shadowMask))
		.sub(vec3(0.008, 0.004, 0.01).mul(midMask));
	// Gentle filmic contrast curve
	const contrasted = stormRgb.pow(vec3(1.06)).mul(1.035).clamp(0, 1);
	const gradedColor = mix(rawRgb, contrasted, stormAmount);

	// Lighter under water: the scattered light fills the frame edge to edge.
	const vignetteDepth = mix(float(0.35), float(0.16), underwater);
	const vignette = smoothstep(1.02, 0.28, screenUV.sub(0.5).length())
		.mul(vignetteDepth)
		.add(vignetteDepth.oneMinus());
	const graded = vec4(gradedColor.mul(vignette), 1);

	pipeline.outputNode = film(graded, uniform(grainAmount));

	return {
		setStormGrade: (amount) => {
			stormAmount.value = amount;
		},
		setSpray: (amount) => {
			sprayAmount.value = amount;
		},
		setBoost: (amount) => {
			boostAmount.value = amount;
			shutter.value = 0.5 + amount * 1.3;
		},
		setUnderwater: (amount, time, depth = 1, horizon = 0.5) => {
			underwater.value = amount;
			underHorizon.value = horizon;
			underDepth.value = Math.max(0.005, depth);
			underTime.value = time;
			if (amount <= 0) return;
			// The sun's light bends toward straight down as it enters the
			// water: shafts converge on the refracted sun, not the real one.
			// Pulled further toward overhead than refraction alone takes it, so
			// that even under a low sun the beams fall nearly parallel, as in a
			// shallow lake, instead of bursting from a point in the frame.
			const sun = atmosphere.sunDirection.value;
			shaftAxis.value.set(sun.x * 0.42, Math.max(sun.y, 0.2) * 1.3 + 1.1, sun.z * 0.42).normalize();
			shaftU.value.set(0, 1, 0).cross(shaftAxis.value);
			if (shaftU.value.lengthSq() < 1e-4) shaftU.value.set(1, 0, 0);
			shaftU.value.normalize();
			shaftV.value.copy(shaftAxis.value).cross(shaftU.value).normalize();
		},
		render: () => pipeline.render(),
		compileAsync: () => scenePass.compileAsync(renderer),
		dispose: () => {
			pipeline.dispose();
			scenePass.dispose();
			glow.dispose();
			occlusion?.dispose();
			shafts?.dispose();
			for (const item of disposables) item.dispose();
		},
	};
};
