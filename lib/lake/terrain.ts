import {
	cameraPosition,
	float,
	mix,
	normalWorld,
	positionWorld,
	texture,
	smoothstep as tslSmoothstep,
	uniform,
	vec2,
	vec3,
} from "three/tsl";
import {
	BufferAttribute,
	BufferGeometry,
	type DataTexture,
	Mesh,
	MeshStandardNodeMaterial,
	type Texture,
	type WebGPURenderer,
} from "three/webgpu";
import { createCaustics } from "./caustics";
import { fbm, lerp, smoothstep, vnoise } from "./noise";
import type { FloatUniform } from "./types";

/** Metres of lake bed one tile of the live caustic net covers. */
const CAUSTIC_TILE = 0.95;

/** Where the camera looks; the terrain grid is densest around here. */
export const FOCUS = { x: 0, z: -12 };

const smin = (a: number, b: number, k: number) => {
	const h = Math.max(k - Math.abs(a - b), 0) / k;
	return Math.min(a, b) - h * h * k * 0.25;
};

const sdCapsule = (
	px: number,
	pz: number,
	ax: number,
	az: number,
	bx: number,
	bz: number,
	r: number
) => {
	const pax = px - ax;
	const paz = pz - az;
	const bax = bx - ax;
	const baz = bz - az;
	const h = Math.min(1, Math.max(0, (pax * bax + paz * baz) / (bax * bax + baz * baz)));
	return Math.hypot(pax - bax * h, paz - baz * h) - r;
};

/**
 * Signed distance to the shoreline in metres: positive on land, negative
 * over water. The lake is a large basin with a narrow bay running toward
 * the camera, plus a prominent forested mid-ground island silhouette.
 */
export const shoreDistance = (x: number, z: number) => {
	const wx =
		x + (vnoise(x * 0.024, z * 0.024, 11) - 0.5) * 15 + (vnoise(x * 0.11, z * 0.11, 12) - 0.5) * 3;
	const wz =
		z + (vnoise(x * 0.024, z * 0.024, 13) - 0.5) * 15 + (vnoise(x * 0.11, z * 0.11, 14) - 0.5) * 3;

	const dLake = (Math.hypot((wx - 10) / 215, (wz + 195) / 165) - 1) * 165;
	const dBay = sdCapsule(wx, wz, 2, -50, 0, 4, 17);
	const water = smin(dLake, dBay, 14);

	// Larger, organic multi-tree island silhouette closer to mid-ground (reference stills 01, 16, 25)
	const island =
		Math.hypot((wx + 32) / 1.25, wz + 146) - 14.5 + (vnoise(x * 0.14, z * 0.14, 17) - 0.5) * 4.5;
	return Math.max(water, -island);
};

/** Terrain height in metres; the water surface is y = 0. */
export const terrainHeight = (x: number, z: number) => {
	const s = shoreDistance(x, z);

	if (s > 0) {
		let h = 1.2 * (1 - Math.exp(-s / 2.6)) + s * 0.058;
		h += (fbm(x * 0.013, z * 0.013, 21) - 0.35) * Math.min(s / 45, 1) * 17;
		h += (vnoise(x * 0.35, z * 0.35, 22) - 0.5) * 0.25 * Math.min(s / 3, 1);

		const r = Math.hypot(x - 10, z + 195);
		const m = smoothstep(380, 930, r);
		if (m > 0) {
			const ridge = 1 - Math.abs(2 * fbm(x * 0.0022, z * 0.0022, 23, 5) - 1);
			// Sharper alpine crags and eroded gullies so distant silhouettes don't look rounded
			const crag = 1 - Math.abs(2 * vnoise(x * 0.0085, z * 0.0085, 29) - 1);
			h += m * (26 + 215 * ridge * ridge + 24 * ridge * crag * crag);
		}
		return Math.max(h, 0.02);
	}

	const open = smoothstep(4, -85, z);
	const maxDepth = lerp(1.8, 12, open);
	const falloff = lerp(6.2, 15.5, open);
	let h = -maxDepth * (1 - Math.exp(s / falloff));
	h += (fbm(x * 0.16, z * 0.16, 24) - 0.5) * 0.3 * smoothstep(0, -3, s);

	// Two pale mid-lake shoal shelves (reference stills 20-22, 27)
	const shoalA = Math.exp(-((x - 32) ** 2 + (z + 92) ** 2) / (21 * 21));
	const shoalB = Math.exp(-((x + 48) ** 2 + (z + 118) ** 2) / (15 * 15));
	const shoal = Math.max(shoalA, shoalB * 0.88);
	h = lerp(h, -0.78, shoal * 0.94);
	return Math.min(h, -0.01);
};

export interface Terrain {
	mesh: Mesh;
	/** 0..1: how far the camera is under the surface (pales the shallows). */
	setUnderwater: (amount: number) => void;
	/** Redraw the live caustics for `time` seconds. */
	update: (renderer: WebGPURenderer, time: number) => void;
	dispose: () => void;
}

/**
 * One grid for everything from the lake bed to the far mountains. Grid
 * lines are bunched around FOCUS so the shallows in front of the camera
 * get sub-metre triangles while the mountains stay coarse.
 */
export const createTerrain = (
	timeNode: FloatUniform,
	noiseTexture: DataTexture,
	ground: { forest: Texture; bed: Texture; rock: Texture },
	segments: number
): Terrain => {
	const half = 1500;
	// 2.25 balances sub-metre triangles in the near shallows with ~2.5x tighter
	// mountain ridge triangles at 800-1200 m so distant peaks show crisp crags.
	const power = 2.25;
	const n = segments;
	const positions = new Float32Array((n + 1) * (n + 1) * 3);

	const axis = (i: number) => {
		const u = (i / n) * 2 - 1;
		return Math.sign(u) * Math.abs(u) ** power * half;
	};

	let p = 0;
	for (let j = 0; j <= n; j++) {
		const z = FOCUS.z + axis(j);
		for (let i = 0; i <= n; i++) {
			const x = FOCUS.x + axis(i);
			positions[p++] = x;
			positions[p++] = terrainHeight(x, z);
			positions[p++] = z;
		}
	}

	const indices = new Uint32Array(n * n * 6);
	let q = 0;
	for (let j = 0; j < n; j++) {
		for (let i = 0; i < n; i++) {
			const a = j * (n + 1) + i;
			const b = a + 1;
			const c = a + n + 1;
			const d = c + 1;
			indices[q++] = a;
			indices[q++] = c;
			indices[q++] = b;
			indices[q++] = b;
			indices[q++] = c;
			indices[q++] = d;
		}
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(positions, 3));
	geometry.setIndex(new BufferAttribute(indices, 1));
	geometry.computeVertexNormals();

	const caustics = createCaustics();
	const cameraUnder = uniform(0);

	const material = new MeshStandardNodeMaterial();
	material.roughness = 0.95;
	material.metalness = 0;

	const y = positionWorld.y;
	const xz = positionWorld.xz;
	// Every noise below is one lookup into the shared tile; `metres` is how
	// much ground one repeat of the tile covers.
	const noise = (metres: number) => texture(noiseTexture, xz.div(metres));

	// Photographed ground, sampled at two sizes and averaged so the repeat
	// of either one alone does not show.
	const photo = (map: Texture, metres: number) =>
		texture(map, xz.div(metres))
			.rgb.add(texture(map, xz.yx.div(metres * 3.7).add(0.37)).rgb)
			.mul(0.5);

	// Bed: silty stones, with algae creeping in with depth.
	// Dark silt and leaf-fall under the banks: pale stone here showed through
	// the shallows as bright teal bands along every shore.
	const bedBase = photo(ground.bed, 2.9)
		.mul(mix(0.38, 0.72, noise(11).r))
		.mul(vec3(0.85, 0.88, 0.72));
	// Out past the shallows the bed is pale silt and sand, the floor of a
	// sunlit lake, with algae in patches and streaks rather than a carpet.
	// (The shallows keep the dark silt: seen from the bank they are what
	// the water's own colour is laid over.)
	// Silt over the stones: the photo's gaps between pebbles read as a net
	// of cracks at a distance, so half its contrast is traded for an even
	// pale fill.
	const sand = photo(ground.bed, 2.9)
		.mul(0.66)
		.add(vec3(0.085, 0.077, 0.058))
		.mul(mix(0.85, 1.2, noise(11).r))
		.mul(vec3(1.05, 1.0, 0.84));
	// Seen from inside the lake, the shallows are pale too: dark there, the
	// bank rising to the surface drew a hard dark line along the horizon.
	const pale = tslSmoothstep(-0.8, -2.6, y).max(cameraUnder.mul(tslSmoothstep(-0.05, -0.5, y)));
	const silt = mix(bedBase, sand, pale);
	const algaeDepth = tslSmoothstep(-0.05, -1.3, y);
	const algaeCarpet = noise(38).b.mul(1.1).add(0.45);
	const algaePatches = tslSmoothstep(0.5, 0.72, noise(23).b.add(noise(7.5).r.sub(0.5).mul(0.35)));
	const algaeMask = algaeDepth.mul(mix(algaeCarpet, algaePatches.mul(0.85), pale));
	const bed = mix(silt, vec3(0.09, 0.13, 0.04), algaeMask.clamp(0, 0.9));

	// Land: forest floor in the shade of the canopy, rock on steep faces.
	// It is leaf litter and moss under trees, not lawn: dark, browner, and
	// broken into dapples. Bright, even ground here read as an open park.
	const floor = photo(ground.forest, 3.3).mul(vec3(0.5, 0.52, 0.34));
	const dapples = tslSmoothstep(0.35, 0.75, noise(6.5).g).mul(0.45).add(0.55);
	const grass = floor.mul(mix(0.3, 0.72, noise(31).r)).mul(dapples);
	const rock = photo(ground.rock, 6.1).mul(mix(0.5, 0.9, noise(13).b));
	const steep = tslSmoothstep(0.82, 0.6, normalWorld.y);
	const nearLand = mix(grass, rock, steep);
	// Beyond the reach of the tree instances, tint the hills as canopy.
	// Clumps at two sizes stand in for individual crowns.
	const canopy = mix(vec3(0.02, 0.06, 0.025), vec3(0.07, 0.15, 0.045), noise(140).r).mul(
		noise(19).g.mul(0.9).add(0.55)
	);
	// Mountains: vertical erosion chutes & pale granite cliff faces (reference still 25),
	// scree above the treeline, forest on everything gentler.
	const strata = texture(noiseTexture, vec2(xz.x.add(xz.y).div(190), y.div(38))).r;
	// Vertical glacial/erosion striations running down the cliff faces
	const chutes = texture(noiseTexture, vec2(xz.x.sub(xz.y.mul(0.6)).div(44), y.div(260))).g;
	const cliffTone = photo(ground.rock, 47).dot(vec3(0.33)).mul(0.65).add(0.35);
	const cliff = mix(
		vec3(0.24, 0.25, 0.26),
		vec3(0.66, 0.65, 0.62),
		strata.mul(0.55).add(chutes.mul(0.45))
	).mul(cliffTone);
	const cliffMask = tslSmoothstep(0.83, 0.58, normalWorld.y.add(noise(58).b.sub(0.5).mul(0.24)))
		.mul(tslSmoothstep(18, 54, y))
		.max(tslSmoothstep(118, 185, y.add(noise(83).r.mul(58))));
	const farness = tslSmoothstep(90, 260, cameraPosition.sub(positionWorld).length());
	const land = mix(mix(nearLand, canopy, farness.mul(0.9)), cliff, cliffMask.mul(farness));

	// The bank's own ground runs right down to the water; bed stone showing
	// above the waterline read as a pale beach strip along every shore.
	const shoreBlend = tslSmoothstep(-0.2, 0.03, y);
	const wetBand = tslSmoothstep(0.35, 0.0, y).mul(tslSmoothstep(-0.12, 0.0, y));
	// Far banks go straight from canopy to water; a sand strip there reads
	// as a bright line along the whole shore.
	const aboveWater = tslSmoothstep(-0.02, 0.02, y);
	let color = mix(bed, land, shoreBlend.max(farness.mul(aboveWater)));
	// The lip of the bank: bare earth where the water has cut it, with
	// shingle washed clean in patches. Ragged along its top edge, dark
	// enough not to read as a beach, and only near enough to be made out.
	const lip = tslSmoothstep(0.6, 0.08, y.add(noise(4.3).g.sub(0.5).mul(0.42))).mul(aboveWater);
	const earth = floor.mul(vec3(0.74, 0.56, 0.42)).mul(noise(2.3).r.mul(0.5).add(0.6));
	const shingle = photo(ground.bed, 1.9).mul(vec3(0.62, 0.6, 0.54));
	const stony = tslSmoothstep(0.52, 0.7, noise(27).r);
	color = mix(color, mix(earth, shingle, stony), lip.mul(farness.oneMinus()).mul(0.85));
	// Damp, dark and a little mossy where the water laps.
	color = mix(color, color.mul(vec3(0.5, 0.62, 0.42)), wetBand.mul(0.85));

	// Caustics: the sun focused by the waves into a net of thin bright lines
	// that pinch, split and re-form as the waves pass (live, from
	// caustics.ts). A slow warp bends the tile so its repeat never lines
	// up, and each colour is taken a hair apart, as the water splits white
	// light at the brightest knots. Only faces that look up at the surface
	// catch them, and they fade as the water deepens.
	const warp = texture(
		noiseTexture,
		xz.div(6.5).add(vec2(timeNode.mul(0.031), timeNode.mul(-0.022)))
	)
		.rb.sub(0.5)
		.add(
			texture(noiseTexture, xz.div(3.1).sub(vec2(timeNode.mul(0.026), timeNode.mul(0.037))))
				.rb.sub(0.5)
				.mul(0.6)
		);
	const causticUV = xz.div(CAUSTIC_TILE).add(warp.mul(0.16));
	const split = vec2(0.006, 0.004);
	const causticRGB = vec3(
		texture(caustics.texture, causticUV.add(split)).r,
		texture(caustics.texture, causticUV).r,
		texture(caustics.texture, causticUV.sub(split)).r
	);
	// Some stretches of the net focus hard and others barely at all, as the
	// waves overhead bunch and spread.
	const focus = texture(
		noiseTexture,
		xz.div(9).add(vec2(timeNode.mul(0.017), timeNode.mul(0.009)))
	).r;
	const caustic = causticRGB.mul(tslSmoothstep(0.25, 0.7, focus).mul(1.1).add(0.4));
	const causticReach = tslSmoothstep(0.0, -0.2, y)
		.mul(tslSmoothstep(-11, -0.9, y))
		.mul(tslSmoothstep(0.35, 0.85, normalWorld.y));
	// Full strength seen from inside the lake; from the bank, through the
	// glare and colour of the surface, about as faint as they always were.
	const causticStrength = mix(float(1.1), float(4.2), cameraUnder);
	color = color.mul(
		caustic
			.mul(vec3(1.06, 1, 0.68))
			.mul(causticReach.mul(causticStrength))
			.add(1)
	);

	material.colorNode = color;

	const mesh = new Mesh(geometry, material);
	mesh.receiveShadow = true;
	mesh.frustumCulled = false;
	mesh.name = "terrain";

	return {
		mesh,
		setUnderwater: (amount) => {
			cameraUnder.value = amount;
		},
		update: (renderer, time) => {
			// The caustic net's own clock: about the pace at which a light
			// chop re-forms it.
			caustics.update(renderer, time * 0.9 + 23);
		},
		dispose: () => {
			geometry.dispose();
			material.dispose();
			caustics.dispose();
		},
	};
};
