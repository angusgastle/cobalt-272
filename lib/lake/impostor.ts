import {
	atan,
	attribute,
	cameraPosition,
	cameraViewMatrix,
	Fn,
	float,
	hash,
	instanceIndex,
	mix,
	positionGeometry,
	positionPrevious,
	positionWorld,
	smoothstep,
	step,
	texture,
	transformDirection,
	vec2,
	vec3,
	vec4,
} from "three/tsl";
import {
	type BufferGeometry,
	Color,
	type DataTexture,
	DoubleSide,
	HalfFloatType,
	InstancedBufferAttribute,
	InstancedMesh,
	LinearFilter,
	LinearMipmapLinearFilter,
	type Material,
	Mesh,
	OrthographicCamera,
	PlaneGeometry,
	RenderTarget,
	Scene,
	Sphere,
	type Texture,
	Vector3,
	type WebGPURenderer,
} from "three/webgpu";
import type { Atmosphere } from "./sky";
import { LEAF_TRANSLUCENCY, TranslucentLambertMaterial } from "./translucency";
import type { FloatUniform } from "./types";

/*
 * Impostors: a tree drawn once, at start-up, from 16 directions into one
 * strip of pictures; every distant copy of that tree is then a single card
 * that turns to face the camera and blends between the two nearest angular
 * views so panning or driving past never pops at frame boundaries.
 */

/** Where one tree stands, how big it is, and its tint. */
export interface TreePlacement {
	x: number;
	y: number;
	z: number;
	yaw: number;
	sx: number;
	sy: number;
	sz: number;
	r: number;
	g: number;
	b: number;
	/** Close enough to the camera to fall inside the sun's shadow map. */
	local: boolean;
}

export interface ImpostorAtlas {
	texture: Texture;
	/** Half the width one picture covers, in the tree's own units. */
	halfWidth: number;
	/** The height one picture covers, in the tree's own units. */
	height: number;
	frames: number;
	dispose: () => void;
}

const TAU = Math.PI * 2;

/**
 * Draw `geometry` from `frames` directions around it into one strip.
 * `material` should be unlit: the pictures store colour, and the cards
 * are lit by the scene's sun when they are drawn.
 */
export const bakeImpostor = (
	renderer: WebGPURenderer,
	geometry: BufferGeometry,
	material: Material,
	frames = 16,
	size = 192
): ImpostorAtlas => {
	const position = geometry.getAttribute("position");
	let radius = 0;
	let top = 0;
	for (let i = 0; i < position.count; i++) {
		radius = Math.max(radius, Math.hypot(position.getX(i), position.getZ(i)));
		top = Math.max(top, position.getY(i));
	}
	const halfWidth = radius * 1.06;
	const height = top * 1.04;

	const scene = new Scene();
	const copies: Mesh[] = [];
	for (let k = 0; k < frames; k++) {
		const copy = new Mesh(geometry, material);
		copy.rotation.y = (-k * TAU) / frames;
		copy.position.x = (k - (frames - 1) / 2) * 2 * halfWidth;
		copy.frustumCulled = false;
		scene.add(copy);
		copies.push(copy);
	}
	const camera = new OrthographicCamera(
		-frames * halfWidth,
		frames * halfWidth,
		height,
		0,
		0.1,
		radius * 2 + 20
	);
	camera.position.set(0, 0, radius + 10);

	const target = new RenderTarget(frames * size, size, {
		type: HalfFloatType,
		depthBuffer: true,
		samples: 4,
		generateMipmaps: true,
		minFilter: LinearMipmapLinearFilter,
		magFilter: LinearFilter,
	});

	const previousTarget = renderer.getRenderTarget();
	const previousColor = renderer.getClearColor(new Color());
	const previousAlpha = renderer.getClearAlpha();
	renderer.setClearColor(new Color(0.05, 0.1, 0.03), 0);
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	renderer.setRenderTarget(previousTarget);
	renderer.setClearColor(previousColor, previousAlpha);
	for (const copy of copies) scene.remove(copy);

	return {
		texture: target.texture,
		halfWidth,
		height,
		frames,
		dispose: () => target.dispose(),
	};
};

export interface ImpostorLook {
	time: FloatUniform;
	noiseTexture: DataTexture;
	atmosphere: Atmosphere;
	/** Darkest and lightest multipliers of the patchy variation in leaf colour. */
	dark: number;
	light: number;
	/**
	 * Draw nothing closer to the camera than this, metres over the ground:
	 * for trees whose full geometry takes over there.
	 */
	hideWithin?: number;
}

/** Compute an exact world bounding sphere for a slice of tree placements so frustum culling works. */
export const computePlacementSphere = (placements: TreePlacement[], padRadius = 1.15): Sphere => {
	if (placements.length === 0) return new Sphere(new Vector3(), 1);
	let cx = 0;
	let cy = 0;
	let cz = 0;
	for (const t of placements) {
		cx += t.x;
		cy += t.y + t.sy * 0.5;
		cz += t.z;
	}
	cx /= placements.length;
	cy /= placements.length;
	cz /= placements.length;
	let maxR = 1;
	for (const t of placements) {
		const r =
			Math.hypot(t.x - cx, t.y + t.sy * 0.5 - cy, t.z - cz) +
			Math.max(t.sx, t.sy, t.sz) * padRadius;
		if (r > maxR) maxR = r;
	}
	return new Sphere(new Vector3(cx, cy, cz), maxR);
};

/** One camera-facing card per placement, dual-frame blended and frustum-culled. */
export const createImpostorMesh = (
	atlas: ImpostorAtlas,
	placements: TreePlacement[],
	look: ImpostorLook
) => {
	const geometry = new PlaneGeometry(1, 1);
	geometry.translate(0, 0.5, 0);
	const origins = new Float32Array(placements.length * 4);
	const extents = new Float32Array(placements.length * 2);
	placements.forEach((tree, i) => {
		origins.set([tree.x, tree.y, tree.z, tree.yaw], i * 4);
		extents.set([atlas.halfWidth * 2 * ((tree.sx + tree.sz) / 2), atlas.height * tree.sy], i * 2);
	});
	geometry.setAttribute("origin", new InstancedBufferAttribute(origins, 4));
	geometry.setAttribute("extent", new InstancedBufferAttribute(extents, 2));

	const origin = attribute("origin", "vec4");
	const extent = attribute("extent", "vec2");
	const toCamera = cameraPosition.xz.sub(origin.xz).normalize();
	const right = vec3(toCamera.y, 0, toCamera.x.negate());
	const facing = vec3(toCamera.x, 0, toCamera.y);
	const card = positionGeometry;

	const phase = hash(instanceIndex).mul(6.283);
	// Spatial wind gust wave matching water.ts (140 m wavelength drifting along +x/+z)
	const gustSample = texture(
		look.noiseTexture,
		origin.xz.div(140).add(vec2(look.time.mul(0.004), look.time.mul(0.0025)))
	).r;
	const gustStrength = smoothstep(0.32, 0.68, gustSample).mul(0.95).add(0.45);
	const sway = look.time
		.mul(1.25)
		.add(phase)
		.sin()
		.mul(card.y.mul(card.y))
		.mul(0.036)
		.mul(gustStrength);

	// Dual-frame angular interpolation: blend between frame0 and frame1 so
	// rotating around impostors never snaps every 22.5 degrees.
	const angle = atan(toCamera.x, toCamera.y).sub(origin.w);
	const continuousFrame = angle.div(TAU).add(4).fract().mul(atlas.frames);
	const frame0 = continuousFrame.floor();
	const frame1 = frame0.add(1).mod(atlas.frames);
	const frameBlend = continuousFrame.fract().toVarying("v_impostorBlend");

	const uv0 = vec2(frame0.add(card.x).add(0.5).div(atlas.frames), card.y.oneMinus()).toVarying(
		"v_impostorUv0"
	);
	const uv1 = vec2(frame1.add(card.x).add(0.5).div(atlas.frames), card.y.oneMinus()).toVarying(
		"v_impostorUv1"
	);
	const sample0 = texture(atlas.texture, uv0);
	const sample1 = texture(atlas.texture, uv1);
	const sample = mix(sample0, sample1, frameBlend);

	const noise = (metres: number) =>
		texture(look.noiseTexture, positionWorld.xz.add(positionWorld.y.mul(0.37)).div(metres));
	const patchy = mix(look.dark, look.light, noise(9).r.mul(0.7).add(noise(2.1).b.mul(0.3)));
	const keepClosed = smoothstep(25, 240, positionWorld.distance(cameraPosition)).mul(2.6).add(1);

	const material = new TranslucentLambertMaterial();
	material.translucency = float(LEAF_TRANSLUCENCY);
	material.side = DoubleSide;
	material.alphaTest = 0.4;
	material.alphaToCoverage = true;
	material.positionNode = Fn(() => {
		// Folded to a point where the real tree stands in for the card.
		const shown = look.hideWithin
			? step(look.hideWithin, origin.xz.distance(cameraPosition.xz))
			: float(1);
		const placed = vec3(origin.x, origin.y, origin.z)
			.add(right.mul(card.x.mul(extent.x).add(sway)).mul(shown))
			.add(vec3(0, card.y.mul(extent.y), 0).mul(shown))
			.toVar();
		positionPrevious.assign(placed);
		return placed;
	})();

	// Relief-perturbed crown normal: combines spherical crown curvature with
	// baked luminance relief so lit/shaded foliage clusters catch directional sun.
	const clumpRelief = sample.g.sub(0.18).mul(0.75);
	const rounded = right
		.mul(card.x.mul(1.75).add(clumpRelief.mul(card.x)))
		.add(vec3(0, card.y.sub(0.42).mul(1.35).add(0.22).add(clumpRelief.mul(0.45)), 0))
		.add(facing.mul(0.65))
		.normalize();
	material.normalNode = transformDirection(rounded, cameraViewMatrix);
	material.colorNode = vec4(sample.rgb.mul(patchy), sample.a.mul(keepClosed).clamp(0, 1));

	geometry.boundingSphere = computePlacementSphere(placements, 1.25);

	const mesh = new InstancedMesh(geometry, material, placements.length);
	const tint = new Color();
	placements.forEach((tree, i) => {
		tint.setRGB(tree.r, tree.g, tree.b);
		mesh.setColorAt(i, tint);
	});
	mesh.boundingSphere = geometry.boundingSphere.clone();
	mesh.frustumCulled = placements.length > 0;
	return mesh;
};
