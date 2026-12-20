import {
	attribute,
	cameraPosition,
	Fn,
	float,
	hash,
	instanceColor,
	mix,
	normalViewGeometry,
	normalWorld,
	positionGeometry,
	positionLocal,
	positionPrevious,
	positionWorld,
	texture,
	smoothstep as tslSmoothstep,
	uniform,
	uv,
	vec2,
	vec3,
	vec4,
} from "three/tsl";
import {
	BufferAttribute,
	BufferGeometry,
	CircleGeometry,
	Color,
	type DataTexture,
	DoubleSide,
	InstancedMesh,
	Matrix4,
	MeshBasicNodeMaterial,
	type MeshLambertNodeMaterial,
	MeshStandardNodeMaterial,
	type PerspectiveCamera,
	Quaternion,
	type Scene,
	Sphere,
	type Texture,
	Vector3,
	Vector4,
	type WebGPURenderer,
} from "three/webgpu";
import type { LakeAssets } from "./assets";
import { createInstanceCuller } from "./gpu-cull";
import {
	bakeImpostor,
	computePlacementSphere,
	createImpostorMesh,
	type ImpostorAtlas,
	type TreePlacement,
} from "./impostor";
import { lerp, mulberry32, vnoise } from "./noise";
import { createHerbGeometries, createShrubGeometries } from "./shore-plants";
import type { Atmosphere } from "./sky";
import { FOCUS, shoreDistance, terrainHeight } from "./terrain";
import { TreeBuilder } from "./tree-builder";
import {
	LEAF_TRANSLUCENCY,
	TranslucentLambertMaterial,
	TranslucentStandardMaterial,
} from "./translucency";
import type { FloatUniform, TreeMode, Vec3Node, Vec4Uniform } from "./types";

/*
 * Trees, rocks, ferns and reeds, all drawn as instanced meshes.
 *
 * Rocks and ferns are scanned CC0 models. Firs are built here from flat
 * cards that carry photographed foliage (see foliage-textures.ts).
 * Broadleaf trees come three ways, chosen by TreeMode: loose cards, trees
 * branched in code, or a scanned tree; the last two are far too heavy to
 * draw by the thousand, so all but the nearest are impostors.
 * Reeds are plain generated blades.
 */

type TimeNode = FloatUniform;

const UP = new Vector3(0, 1, 0);

/**
 * A fir of unit height: a tapering trunk with whorls of boughs. Each bough
 * is two cards rolled either way about its own axis, so it has some body
 * from every direction instead of vanishing when seen edge-on.
 */
const createConiferGeometry = (seed: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	tree.tube(new Vector3(0, 0, 0), new Vector3(0, 0.97, 0), 0.027, 0.003, 7);

	const whorls = 9;
	for (let i = 0; i < whorls; i++) {
		const t = i / (whorls - 1);
		const count = Math.round(lerp(5, 3, t));
		const length = lerp(0.25, 0.07, t ** 0.85);
		const turn = rand() * Math.PI * 2;
		for (let b = 0; b < count; b++) {
			const azimuth = turn + (b / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
			// Low boughs droop, high ones reach up.
			const lift = lerp(-0.42, 0.5, t) + (rand() - 0.5) * 0.2;
			const reach = length * (0.8 + rand() * 0.35);
			const root = new Vector3(0, lerp(0.17, 0.93, t) + (rand() - 0.5) * 0.03, 0);
			const out = new Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
			const along = out.clone().multiplyScalar(Math.cos(lift)).addScaledVector(UP, Math.sin(lift));
			const across = new Vector3().crossVectors(along, UP).normalize();
			const over = new Vector3().crossVectors(across, along).normalize();
			const shading = out.clone().multiplyScalar(0.75).addScaledVector(UP, 0.66).normalize();
			for (const roll of [-0.7, 0.7]) {
				const side = across
					.clone()
					.multiplyScalar(Math.cos(roll))
					.addScaledVector(over, Math.sin(roll))
					.multiplyScalar(reach * 0.5);
				const tip = root.clone().addScaledVector(along, reach);
				tree.card(
					[
						root.clone().sub(side),
						root.clone().add(side),
						tip.clone().sub(side),
						tip.clone().add(side),
					],
					shading
				);
			}
		}
	}

	// The leading shoot: two upright crossed cards.
	for (const azimuth of [0.4, 0.4 + Math.PI / 2]) {
		const side = new Vector3(Math.cos(azimuth), 0, Math.sin(azimuth)).multiplyScalar(0.05);
		const root = new Vector3(0, 0.88, 0);
		const tip = new Vector3(0, 1.02, 0);
		tree.card(
			[
				root.clone().sub(side),
				root.clone().add(side),
				tip.clone().sub(side),
				tip.clone().add(side),
			],
			UP
		);
	}
	return tree.build();
};

interface CrownShape {
	/** Height at which the trunk forks, as a share of the tree's height. */
	fork: number;
	/** How far the crown spreads sideways. */
	spread: number;
	/** How many rounded lobes the crown is made of. */
	lobes: number;
}

/**
 * A broadleaf tree of unit height: trunk, limbs, and a crown made of
 * several rounded lobes of small leaf sprays. Sprays deep inside the
 * crown are marked darker, so each lobe reads as a lit, rounded mass.
 */
const createBroadleafGeometry = (seed: number, shape: CrownShape) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const fork = new Vector3((rand() - 0.5) * 0.05, shape.fork, (rand() - 0.5) * 0.05);
	// A trunk that flares at the root and wanders a little on its way up.
	const bend = new Vector3((rand() - 0.5) * 0.09, shape.fork * 0.5, (rand() - 0.5) * 0.09);
	tree.tube(new Vector3(0, -0.02, 0), new Vector3(0, 0.05, 0), 0.062, 0.04, 8);
	tree.tube(new Vector3(0, 0.05, 0), bend, 0.04, 0.032, 8);
	tree.tube(bend, fork, 0.032, 0.025, 8);

	const crownHeight = 1 - shape.fork;
	const crownCentre = new Vector3(0, shape.fork + crownHeight * 0.52, 0);
	for (let l = 0; l < shape.lobes; l++) {
		const a = (l / shape.lobes) * Math.PI * 2 + rand() * 0.9;
		// One lobe sits on top; the rest ring the crown at varying heights.
		const top = l === 0;
		const lobe = new Vector3(
			top ? 0 : Math.cos(a) * shape.spread * (0.55 + rand() * 0.3),
			shape.fork + crownHeight * (top ? 0.78 : 0.3 + rand() * 0.4),
			top ? 0 : Math.sin(a) * shape.spread * (0.55 + rand() * 0.3)
		);
		const radius = shape.spread * (0.5 + rand() * 0.25);
		// Each limb kinks once on its way out, then splits into the lobe.
		const limbEnd = lobe.clone().addScaledVector(UP, -radius * 0.25);
		const elbow = fork
			.clone()
			.lerp(limbEnd, 0.45)
			.add(new Vector3((rand() - 0.5) * 0.07, 0.04, (rand() - 0.5) * 0.07));
		tree.tube(fork, elbow, 0.021, 0.014, 5);
		tree.tube(elbow, limbEnd, 0.014, 0.006, 5);
		for (let k = 0; k < 2; k++) {
			const twig = lobe
				.clone()
				.add(new Vector3(rand() - 0.5, rand() * 0.6, rand() - 0.5).multiplyScalar(radius * 1.1));
			tree.tube(limbEnd, twig, 0.006, 0.002, 4);
		}

		const sprays = 13;
		for (let i = 0; i < sprays; i++) {
			const direction = new Vector3(rand() - 0.5, rand() - 0.42, rand() - 0.5).normalize();
			const at = lobe
				.clone()
				.add(
					new Vector3(direction.x, direction.y * 0.8, direction.z).multiplyScalar(
						radius * (0.6 + rand() * 0.4)
					)
				);
			const facing = direction
				.clone()
				.add(new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(0.9))
				.normalize();
			const side = new Vector3()
				.crossVectors(facing, Math.abs(facing.y) > 0.9 ? new Vector3(1, 0, 0) : UP)
				.normalize();
			const other = new Vector3().crossVectors(facing, side);
			const spin = rand() * Math.PI * 2;
			const half = radius * (0.5 + rand() * 0.25);
			const u = side
				.clone()
				.multiplyScalar(Math.cos(spin))
				.addScaledVector(other, Math.sin(spin))
				.multiplyScalar(half);
			const v = side
				.clone()
				.multiplyScalar(-Math.sin(spin))
				.addScaledVector(other, Math.cos(spin))
				.multiplyScalar(half);
			// Outer and upper sprays catch the light; inner, lower ones do not.
			const outward = at.clone().sub(crownCentre);
			const exposure =
				outward.length() / (shape.spread * 1.25) + (at.y - crownCentre.y) / crownHeight;
			tree.card(
				[
					at.clone().sub(u).sub(v),
					at.clone().sub(u).add(v),
					at.clone().add(u).sub(v),
					at.clone().add(u).add(v),
				],
				outward.clone().addScaledVector(UP, 0.12).normalize(),
				0.25 + exposure * 0.75
			);
		}
	}
	return tree.build();
};

interface GrowthShape {
	/** Height of the bare trunk before the first limb, 0..1 of the trunk. */
	clear: number;
	/** How far limbs angle away from the trunk, in radians. */
	splay: number;
	/** How much every branch wanders as it grows. */
	wander: number;
	/** Sideways lean of the whole tree. */
	lean: number;
}

/**
 * A broadleaf tree grown the way a tree grows: a trunk that puts out
 * limbs, limbs that put out branches, branches that put out twigs, and
 * small leaf sprays hung on the twigs. Unit height.
 */
const createGrownBroadleafGeometry = (seed: number, shape: GrowthShape) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const SIDES = [8, 6, 4, 3];
	const SEGMENTS = [5, 4, 3, 2];
	// Upward pull per level: limbs reach up, twigs sag under their leaves.
	const LIFT = [0.1, 0.16, 0.04, -0.1];
	const tips: { at: Vector3; along: Vector3 }[] = [];

	const grow = (from: Vector3, heading: Vector3, length: number, radius: number, level: number) => {
		const segments = SEGMENTS[level];
		const p = from.clone();
		const d = heading.clone();
		for (let i = 0; i < segments; i++) {
			const wander = shape.wander * (level === 0 ? 0.35 : 1);
			d.add(new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(wander));
			d.y += LIFT[level];
			d.normalize();
			const q = p.clone().addScaledVector(d, length / segments);
			const taper = level === 0 ? 0.5 : 0.62;
			const r0 = radius * (1 - (i / segments) * taper);
			const r1 = radius * (1 - ((i + 1) / segments) * taper);
			tree.tube(p, q, r0, r1, SIDES[level]);

			if (level < 3) {
				let children = level === 0 ? 2 : level === 1 ? 2 : 1;
				if (level === 0 && i / segments < shape.clear) children = 0;
				if (level === 0 && i === segments - 1) children = 3;
				if (level === 1 && i === 0) children = 1;
				const side = new Vector3()
					.crossVectors(d, Math.abs(d.y) > 0.9 ? new Vector3(1, 0, 0) : UP)
					.normalize();
				const other = new Vector3().crossVectors(d, side);
				const turn = rand() * Math.PI * 2;
				for (let c = 0; c < children; c++) {
					// Children leave at evenly spread angles round the parent.
					const azimuth = turn + (c / children) * Math.PI * 2 + (rand() - 0.5) * 0.9;
					const angle = shape.splay * (0.75 + rand() * 0.5) * (level === 0 ? 1 : 0.85);
					const out = side
						.clone()
						.multiplyScalar(Math.cos(azimuth))
						.addScaledVector(other, Math.sin(azimuth));
					const childHeading = d
						.clone()
						.multiplyScalar(Math.cos(angle))
						.addScaledVector(out, Math.sin(angle));
					const start = p.clone().lerp(q, 0.3 + rand() * 0.7);
					grow(
						start,
						childHeading,
						length * (level === 0 ? 0.6 : 0.56) * (0.8 + rand() * 0.4),
						r1 * (level === 0 ? 0.55 : 0.6),
						level + 1
					);
				}
			}
			if (level === 3 || (level === 2 && i === segments - 1)) {
				tips.push({ at: q.clone(), along: d.clone() });
			}
			p.copy(q);
		}
	};

	// A flared foot, then the trunk.
	tree.tube(new Vector3(0, -0.02, 0), new Vector3(0, 0.035, 0), 0.058, 0.036, 8);
	grow(
		new Vector3(0, 0.035, 0),
		new Vector3(shape.lean, 1, (rand() - 0.5) * shape.lean).normalize(),
		0.5,
		0.036,
		0
	);

	// Leaves: two small sprays at every twig tip.
	const crown = new Vector3();
	for (const tip of tips) crown.add(tip.at);
	crown.divideScalar(tips.length);
	let reach = 0;
	let top = 0;
	for (const tip of tips) {
		reach = Math.max(reach, Math.hypot(tip.at.x - crown.x, tip.at.z - crown.z));
		top = Math.max(top, tip.at.y);
	}
	for (const tip of tips) {
		const outward = tip.at.clone().sub(crown);
		const exposure = outward.length() / (reach * 1.15) + outward.y / (top - crown.y) / 2;
		const lit = outward.clone().normalize().addScaledVector(UP, 0.12).normalize();
		for (let k = 0; k < 2; k++) {
			// One spray lies along the twig; the other turns across it.
			const facing = (k === 0 ? UP.clone() : outward.clone().normalize())
				.add(new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(0.8))
				.normalize();
			const u = new Vector3().crossVectors(facing, tip.along).normalize();
			if (u.lengthSq() < 0.5) continue;
			const v = new Vector3().crossVectors(u, facing).normalize();
			const half = 0.043 + rand() * 0.02;
			const at = tip.at.clone().addScaledVector(tip.along, half * 0.5);
			u.multiplyScalar(half);
			v.multiplyScalar(half);
			tree.card(
				[
					at.clone().sub(u).sub(v),
					at.clone().sub(u).add(v),
					at.clone().add(u).sub(v),
					at.clone().add(u).add(v),
				],
				lit,
				0.3 + exposure * 0.7
			);
		}
	}
	tree.fitHeight();
	return tree.build();
};

/**
 * A willow of unit height that leans out along +x: a bent trunk, arching
 * limbs, and curtains of leaf sprays hanging from them toward the water.
 */
const createWillowGeometry = (seed: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const knee = new Vector3(0.1, 0.3, 0);
	const crown = new Vector3(0.24, 0.56, 0);
	tree.tube(new Vector3(0, 0, 0), knee, 0.04, 0.03, 7);
	tree.tube(knee, crown, 0.03, 0.02, 6);

	const hang = (from: Vector3, length: number, width: number) => {
		// A strand: square sprays stacked downward, each turned a little.
		const pieces = Math.max(2, Math.round(length / width));
		const turn = rand() * Math.PI;
		for (let k = 0; k < pieces; k++) {
			const a = turn + k * 0.9;
			const side = new Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(width * 0.5);
			const top = from.clone().addScaledVector(UP, -k * width * 0.86);
			const bottom = top.clone().addScaledVector(UP, -width);
			tree.card(
				[
					top.clone().sub(side),
					top.clone().add(side),
					bottom.clone().sub(side),
					bottom.clone().add(side),
				],
				new Vector3(from.x - crown.x, 0.5, from.z).normalize()
			);
		}
	};

	const limbs = 9;
	for (let i = 0; i < limbs; i++) {
		const a = (i / limbs) * Math.PI * 2 + rand() * 0.5;
		// Limbs reach further out over the water (+x) than back to land.
		const reach = 0.2 + rand() * 0.1 + Math.max(0, Math.cos(a)) * 0.16;
		const mid = crown
			.clone()
			.add(new Vector3(Math.cos(a) * reach * 0.55, 0.2 + rand() * 0.1, Math.sin(a) * reach * 0.55));
		const end = crown
			.clone()
			.add(new Vector3(Math.cos(a) * reach, 0.14 + rand() * 0.12, Math.sin(a) * reach));
		tree.tube(crown, mid, 0.014, 0.008, 4);
		tree.tube(mid, end, 0.008, 0.003, 4);
		for (const [at, share] of [
			[mid, 0.5],
			[end, 1],
			[mid.clone().lerp(end, 0.5), 0.8],
		] as [Vector3, number][]) {
			for (let k = 0; k < 2; k++) {
				const from = at.clone().add(new Vector3((rand() - 0.5) * 0.1, 0.03, (rand() - 0.5) * 0.1));
				hang(from, (0.3 + rand() * 0.3) * share + 0.12, 0.13 + rand() * 0.05);
			}
		}
	}
	return tree.build();
};

/** A whole tree on two crossed upright cards, for the distant slopes. */
const createImpostorGeometry = () => {
	const tree = new TreeBuilder();
	for (const azimuth of [0, Math.PI / 2]) {
		const side = new Vector3(Math.cos(azimuth), 0, Math.sin(azimuth)).multiplyScalar(0.5);
		const root = new Vector3(0, 0, 0);
		const tip = new Vector3(0, 1, 0);
		tree.card(
			[
				root.clone().sub(side),
				root.clone().add(side),
				tip.clone().sub(side),
				tip.clone().add(side),
			],
			UP
		);
	}
	return tree.build();
};

/** A fallen trunk of unit length lying along x, with two broken stubs. */
const createLogGeometry = () => {
	const tree = new TreeBuilder();
	tree.tube(new Vector3(-0.5, 0, 0), new Vector3(0.5, 0.02, 0), 0.06, 0.04, 9);
	tree.tube(new Vector3(-0.1, 0.03, 0), new Vector3(0.02, 0.2, 0.08), 0.02, 0.008, 5);
	tree.tube(new Vector3(0.22, 0.02, 0), new Vector3(0.3, 0.1, -0.12), 0.016, 0.006, 5);
	return tree.build();
};

/**
 * A snag of unit height: the dead trunk of a drowned tree, standing a
 * little crooked, with a few broken branch stubs and a ragged top where
 * the crown snapped off.
 */
const createSnagGeometry = (seed: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const segments = 5;
	let at = new Vector3(0, 0, 0);
	let radius = 0.05;
	for (let i = 0; i < segments; i++) {
		const next = new Vector3(
			at.x + (rand() - 0.5) * 0.04,
			((i + 1) / segments) * 0.86,
			at.z + (rand() - 0.5) * 0.04
		);
		const along = next.clone().sub(at).normalize();
		const thinner = radius * (0.9 + rand() * 0.07);
		// Start a little inside the piece below, so a kink leaves no gap.
		tree.tube(at.clone().addScaledVector(along, -radius * 0.3), next, radius, thinner, 8);
		if (i > 0 && rand() < 0.65) {
			const a = rand() * Math.PI * 2;
			const out = new Vector3(Math.cos(a), 0.25 + rand() * 0.7, Math.sin(a)).normalize();
			const root = at.clone().lerp(next, 0.3 + rand() * 0.6);
			// Snapped off short, so blunt.
			tree.tube(
				root,
				root.clone().addScaledVector(out, 0.05 + rand() * 0.09),
				thinner * 0.4,
				thinner * 0.22,
				6
			);
		}
		at = next;
		radius = thinner;
	}
	// The break: a nearly flat cap across the trunk, and round its rim a
	// few blunt shards of different heights where the wood tore.
	const base = at.clone().sub(new Vector3(0, radius * 0.3, 0));
	tree.tube(base, at.clone().add(new Vector3(0, 0.012, 0)), radius, radius * 0.15, 8);
	const turn = rand() * Math.PI * 2;
	const shards = 3 + Math.floor(rand() * 2);
	for (let k = 0; k < shards; k++) {
		const a = turn + (k / shards) * Math.PI * 2 + (rand() - 0.5) * 0.6;
		const out = new Vector3(Math.cos(a), 0, Math.sin(a));
		const width = radius * (0.34 + rand() * 0.2);
		const foot = base.clone().addScaledVector(out, radius - width);
		const high = k === 0 ? 0.07 + rand() * 0.05 : 0.02 + rand() * 0.04;
		tree.tube(
			foot,
			foot
				.clone()
				.addScaledVector(out, width * 0.3)
				.add(new Vector3(0, high, 0)),
			width,
			width * 0.3,
			6
		);
	}
	tree.fitHeight();
	return tree.build();
};

/** A clump of grass or reed blades of unit height. */
const createReedGeometry = () => {
	const rand = mulberry32(61);
	const blades = 8;
	const rows = 4;
	const positions: number[] = [];
	const normals: number[] = [];
	const foliage: number[] = [];
	const indices: number[] = [];

	for (let b = 0; b < blades; b++) {
		const angle = rand() * Math.PI * 2;
		const rootR = rand() * 0.07;
		const rootX = Math.cos(angle) * rootR;
		const rootZ = Math.sin(angle) * rootR;
		const lean = 0.08 + rand() * 0.32;
		const leanAngle = rand() * Math.PI * 2;
		const height = 0.55 + rand() * 0.45;
		const width = 0.012 + rand() * 0.01;
		const side = rand() * Math.PI;
		const start = positions.length / 3;

		for (let r = 0; r < rows; r++) {
			const t = r / (rows - 1);
			const bendOut = lean * t * t;
			const cx = rootX + Math.cos(leanAngle) * bendOut;
			const cz = rootZ + Math.sin(leanAngle) * bendOut;
			const w = width * (1 - t * 0.92);
			positions.push(cx - Math.cos(side) * w, height * t, cz - Math.sin(side) * w);
			positions.push(cx + Math.cos(side) * w, height * t, cz + Math.sin(side) * w);
			for (let k = 0; k < 2; k++) {
				normals.push(Math.cos(leanAngle) * 0.35, 0.94, Math.sin(leanAngle) * 0.35);
				foliage.push(t);
			}
			if (r < rows - 1) {
				const a = start + r * 2;
				indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
			}
		}
	}

	const out = new BufferGeometry();
	out.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
	out.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
	out.setAttribute("foliage", new BufferAttribute(new Float32Array(foliage), 1));
	out.setIndex(indices);
	return out;
};

/**
 * A clump of bulrushes (cattails), about unit height: round stems, some
 * topped with a brown seed head and a thin spike, and long strap leaves
 * that arch outward. `foliage` runs 0 at the root to 1 at the tip; `head`
 * is 1 on the seed heads.
 */
const createBulrushGeometry = () => {
	const rand = mulberry32(83);
	const positions: number[] = [];
	const normals: number[] = [];
	const foliage: number[] = [];
	const heads: number[] = [];
	const indices: number[] = [];
	const SIDES = 4;

	/** A tapered tube along a gentle curve, from (x, y0, z) up to y1. */
	const tube = (
		x: number,
		z: number,
		y0: number,
		y1: number,
		r0: number,
		r1: number,
		rows: number,
		lean: number,
		leanAngle: number,
		head: number,
		tipCap: boolean
	) => {
		const start = positions.length / 3;
		for (let r = 0; r < rows; r++) {
			const t = r / (rows - 1);
			const y = y0 + (y1 - y0) * t;
			const bend = lean * y * y;
			const cx = x + Math.cos(leanAngle) * bend;
			const cz = z + Math.sin(leanAngle) * bend;
			const radius = r0 + (r1 - r0) * t;
			for (let k = 0; k < SIDES; k++) {
				const a = (k / SIDES) * Math.PI * 2;
				const nx = Math.cos(a);
				const nz = Math.sin(a);
				positions.push(cx + nx * radius, y, cz + nz * radius);
				normals.push(nx, 0.25, nz);
				foliage.push(y);
				heads.push(head);
			}
		}
		for (let r = 0; r < rows - 1; r++) {
			for (let k = 0; k < SIDES; k++) {
				const a = start + r * SIDES + k;
				const b = start + r * SIDES + ((k + 1) % SIDES);
				indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
			}
		}
		if (tipCap) {
			const top = start + (rows - 1) * SIDES;
			const c = positions.length / 3;
			const bend = lean * y1 * y1;
			positions.push(x + Math.cos(leanAngle) * bend, y1 + r1 * 0.8, z + Math.sin(leanAngle) * bend);
			normals.push(0, 1, 0);
			foliage.push(y1);
			heads.push(head);
			for (let k = 0; k < SIDES; k++) indices.push(top + k, top + ((k + 1) % SIDES), c);
		}
		return (y: number) => {
			const bend = lean * y * y;
			return [x + Math.cos(leanAngle) * bend, z + Math.sin(leanAngle) * bend];
		};
	};

	// Stems, most of them carrying a seed head two-thirds to four-fifths up.
	const stems = 7;
	for (let i = 0; i < stems; i++) {
		const angle = rand() * Math.PI * 2;
		const rootR = Math.sqrt(rand()) * 0.12;
		const x = Math.cos(angle) * rootR;
		const z = Math.sin(angle) * rootR;
		const height = 0.72 + rand() * 0.28;
		const lean = 0.04 + rand() * 0.1;
		const leanAngle = angle + (rand() - 0.5) * 1.2;
		const at = tube(x, z, 0, height, 0.008, 0.004, 4, lean, leanAngle, 0, false);
		if (rand() < 0.75) {
			const headLength = 0.1 + rand() * 0.06;
			const headBase = height - headLength - 0.07 - rand() * 0.05;
			const [hx, hz] = at(headBase);
			tube(hx, hz, headBase, headBase + headLength, 0.022, 0.021, 3, 0, 0, 1, true);
		}
	}

	// Strap leaves: flat, arching out and over, often taller than the stems.
	const leaves = 9;
	const rows = 6;
	for (let i = 0; i < leaves; i++) {
		const angle = rand() * Math.PI * 2;
		const rootR = rand() * 0.1;
		const rootX = Math.cos(angle) * rootR;
		const rootZ = Math.sin(angle) * rootR;
		const height = 0.6 + rand() * 0.45;
		const lean = 0.12 + rand() * 0.35;
		const leanAngle = angle + (rand() - 0.5) * 0.8;
		const width = 0.012 + rand() * 0.008;
		const side = leanAngle + Math.PI / 2;
		const start = positions.length / 3;
		for (let r = 0; r < rows; r++) {
			const t = r / (rows - 1);
			const bendOut = lean * t * t;
			const cx = rootX + Math.cos(leanAngle) * bendOut;
			const cz = rootZ + Math.sin(leanAngle) * bendOut;
			// Arching leaves droop a little at the tip.
			const y = height * t - lean * 0.35 * t * t * t;
			const w = width * (1 - t * 0.85);
			positions.push(cx - Math.cos(side) * w, y, cz - Math.sin(side) * w);
			positions.push(cx + Math.cos(side) * w, y, cz + Math.sin(side) * w);
			for (let k = 0; k < 2; k++) {
				normals.push(Math.cos(leanAngle) * 0.45, 0.89, Math.sin(leanAngle) * 0.45);
				foliage.push(t);
				heads.push(0);
			}
			if (r < rows - 1) {
				const a = start + r * 2;
				indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
			}
		}
	}

	const out = new BufferGeometry();
	out.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
	out.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
	out.setAttribute("foliage", new BufferAttribute(new Float32Array(foliage), 1));
	out.setAttribute("head", new BufferAttribute(new Float32Array(heads), 1));
	out.setIndex(indices);
	out.computeBoundingSphere();
	return out;
};

/**
 * Hierarchical wind motion: spatial wind-gust waves traveling across the basin
 * (matching the 140 m gust field on the water) drive low-frequency trunk sway
 * plus high-frequency leaf-tip flutter on foliage vertices.
 */
const swayNode = (
	time: TimeNode,
	noiseTexture: DataTexture,
	amount: number,
	flutterAmount = 0,
	boat?: Vec4Uniform
) => {
	// Each plant's own phase, from its tint rather than its index: culled
	// meshes (gpu-cull.ts) are drawn in a different order every frame, and
	// the tint travels with the plant.
	const phase = hash(instanceColor.dot(vec3(127.1, 311.7, 74.7)).mul(4096)).mul(6.283);
	const h = positionGeometry.y.max(0);
	const gustSample = texture(
		noiseTexture,
		positionWorld.xz.div(140).add(vec2(time.mul(0.004), time.mul(0.0025)))
	).r;
	const gust = tslSmoothstep(0.32, 0.68, gustSample).mul(0.95).add(0.45);
	const bend = h.mul(h).mul(amount).mul(gust);
	let offset: Vec3Node = vec3(
		time.mul(1.22).add(phase).sin().mul(bend),
		0,
		time.mul(0.88).add(phase.mul(1.7)).cos().mul(bend).mul(0.72)
	);
	if (flutterAmount > 0) {
		const isLeaf = attribute("foliage", "float").greaterThan(0.05).select(1, 0);
		const flutterPhase = positionGeometry.x
			.mul(19)
			.add(positionGeometry.z.mul(23))
			.add(phase.mul(3.1));
		const flutter = time.mul(5.8).add(flutterPhase).sin().mul(flutterAmount).mul(gust).mul(isLeaf);
		offset = offset.add(vec3(flutter, flutter.mul(0.45), flutter.mul(0.8)));
	}
	if (boat) {
		// Pushed aside by the hull: bend away from the nearest point on the
		// boat's centre line, and down a little so the blade does not
		// stretch. Instanced meshes sit at the origin, so positionLocal is
		// already in world space here.
		const at = positionLocal.xz;
		const along = at.sub(boat.xy).dot(boat.zw).clamp(-HULL_HALF_LENGTH, HULL_HALF_LENGTH);
		const away = at.sub(boat.xy.add(boat.zw.mul(along)));
		const distance = away.length().max(0.001);
		const push = tslSmoothstep(3.2, 1.1, distance).mul(h.mul(h)).mul(1.1);
		const dir = away.div(distance);
		offset = offset.add(vec3(dir.x.mul(push), push.mul(-0.4), dir.y.mul(push)));
	}
	const node = Fn(() => {
		// Plants stand still, so last frame's position (for the motion
		// vectors) is this frame's before the wind moves it. Set here because
		// three's own previous-frame matrices are wrong for culled meshes.
		positionPrevious.assign(positionLocal);
		return positionLocal.add(offset);
	})();
	swaying.add(node);
	return node;
};

/** Position nodes made by swayNode or stillNode: materials that are safe to cull on the GPU. */
const swaying = new WeakSet<object>();

/** The position of something that never moves, in the form the GPU culling needs. */
const stillNode = () => {
	const node = Fn(() => {
		positionPrevious.assign(positionLocal);
		return positionLocal;
	})();
	swaying.add(node);
	return node;
};

/** Half the boat's length, metres: the stretch of keel that pushes plants aside. */
const HULL_HALF_LENGTH = 4.2;

/** Partition tree placements into 6 angular sectors around the lake center so off-screen banks frustum-cull. */
const sectorizePlacements = (placements: TreePlacement[], sectors = 6): TreePlacement[][] => {
	if (placements.length <= 24) return placements.length > 0 ? [placements] : [];
	const buckets: TreePlacement[][] = Array.from({ length: sectors }, () => []);
	for (const p of placements) {
		const angle = Math.atan2(p.z + 150, p.x - 10);
		const idx = Math.floor(((angle + Math.PI) / (Math.PI * 2)) * sectors) % sectors;
		buckets[idx].push(p);
	}
	return buckets.filter((b) => b.length > 0);
};

/** Compute an exact world-space bounding sphere for any populated InstancedMesh and enable frustum culling. */
const computeInstancedBounds = (mesh: InstancedMesh, unitRadius: number) => {
	if (mesh.count === 0) {
		mesh.frustumCulled = false;
		return;
	}
	const m = new Matrix4();
	const pos = new Vector3();
	const sc = new Vector3();
	const q = new Quaternion();
	let cx = 0;
	let cy = 0;
	let cz = 0;
	const pts: { x: number; y: number; z: number; r: number }[] = [];
	for (let i = 0; i < mesh.count; i++) {
		mesh.getMatrixAt(i, m);
		m.decompose(pos, q, sc);
		const r = Math.max(sc.x, sc.y, sc.z) * unitRadius;
		cx += pos.x;
		cy += pos.y;
		cz += pos.z;
		pts.push({ x: pos.x, y: pos.y, z: pos.z, r });
	}
	cx /= mesh.count;
	cy /= mesh.count;
	cz /= mesh.count;
	let maxR = 1;
	for (const p of pts) {
		const d = Math.hypot(p.x - cx, p.y - cy, p.z - cz) + p.r;
		if (d > maxR) maxR = d;
	}
	mesh.boundingSphere = new Sphere(new Vector3(cx, cy, cz), maxR);
	mesh.frustumCulled = true;
};

const slopeAt = (x: number, z: number) => {
	const e = 1.5;
	const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
	const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
	return Math.hypot(dx, dz) / (2 * e);
};

export interface VegetationCounts {
	conifers: number;
	broadleaf: number;
	willows: number;
	slopeTrees: number;
	logs: number;
	lilyPads: number;
	/** Shrubs of every habit along the banks. */
	bushes: number;
	/** Patches of nettles and flowering stems on the banks. */
	herbs: number;
	/** Scanned fallen trunks, stumps and driftwood round the whole lake. */
	fallenTrunks: number;
	stumps: number;
	driftwood: number;
	rocks: number;
	/** Dead trunks standing in the shallows. */
	snags: number;
	/** Boulders and sunken logs on the lake bed, and weed growing up from it. */
	bedRocks: number;
	bedLogs: number;
	deepWeed: number;
	ferns: number;
	reeds: number;
	/** Bulrush clumps, gathered in small stands along the waterline. */
	bulrushes: number;
}

export interface Vegetation {
	/** Cull the plants and trees to what `camera` (and its shadow and mirror) can see. */
	cull: (renderer: WebGPURenderer, camera: PerspectiveCamera) => void;
	/** Where the boat is, so the reeds and ferns it noses into bend aside. */
	setBoat: (x: number, z: number, heading: number) => void;
	dispose: () => void;
}

export const createVegetation = (
	scene: Scene,
	time: TimeNode,
	noiseTexture: DataTexture,
	assets: LakeAssets,
	atmosphere: Atmosphere,
	counts: VegetationCounts,
	trees: { mode: TreeMode; renderer: WebGPURenderer; lite: boolean }
): Vegetation => {
	const rand = mulberry32(2026);
	// x, z, and the unit forward direction of the boat; far away until set.
	const boat: Vec4Uniform = uniform(new Vector4(1e5, 1e5, 0, -1));
	const matrix = new Matrix4();
	const quaternion = new Quaternion();
	const position = new Vector3();
	const scale = new Vector3();
	const up = UP;
	const tint = new Color();
	const meshes: InstancedMesh[] = [];
	const atlases: ImpostorAtlas[] = [];
	// Roughly where the camera stands, for choosing the nearest trees.
	const CAMERA = { x: 0.6, z: 14 };
	/** On the banks round the dock, which are planted more densely than the rest. */
	const besideDock = (x: number, z: number) =>
		Math.abs(x - FOCUS.x) < 80 && z < FOCUS.z + 45 && z > FOCUS.z - 90;

	// ── Trees ───────────────────────────────────────────────
	// 0 on wood; on leaves, how exposed to the light the spray is (0.3..1).
	const foliageShade = attribute("foliage", "float");
	const foliageMask = foliageShade.greaterThan(0.01).select(1, 0);
	// Texture lookups stand in for 3D noise: slide the tile with height so
	// vertical faces do not smear.
	const noise = (metres: number) =>
		texture(noiseTexture, positionWorld.xz.add(positionWorld.y.mul(0.37)).div(metres));
	const dapple = noise(9).r;
	const fine = noise(2.1).b;
	const underside = tslSmoothstep(-0.55, 0.5, normalWorld.y).mul(0.6).add(0.4);

	// Cards far from the camera cover only a few pixels, where the averaged
	// transparency would fall below the cut-off and the tree would thin to
	// a bare trunk. Strengthen it with distance to keep the canopy closed.
	const keepClosed = tslSmoothstep(25, 240, positionWorld.distance(cameraPosition)).mul(2.6).add(1);
	// Leaves the camera is about to pass through thin away instead of
	// filling the screen with one huge blurred spray.
	const clearOfCamera = tslSmoothstep(1.4, 3.6, positionWorld.distance(cameraPosition));

	const treeMaterial = (
		bark: Texture,
		cards: Texture,
		tone: [number, number, number],
		dark: number,
		light: number,
		barkRepeat = 1,
		coverage = 1,
		hollow = 0.12,
		// How far the top sways and the leaves flutter, and whether the hull
		// pushes the plant aside. The defaults suit a tree of unit height
		// scaled up; plants built in metres need far less. `fade` thins the
		// plant away over the last 30 m before that distance from the camera,
		// for small plants that are not drawn at all beyond it.
		motion: { sway: number; flutter: number; parts?: boolean; fade?: number } = {
			sway: 0.032,
			flutter: 0.0085,
		}
	) => {
		const material = new TranslucentLambertMaterial();
		material.side = DoubleSide;
		material.alphaTest = 0.42;
		material.alphaToCoverage = true;
		material.normalNode = normalViewGeometry;
		material.translucency = foliageMask.mul(LEAF_TRANSLUCENCY);
		const leafSample = texture(cards, uv());
		const leaf = leafSample.rgb
			.mul(vec3(...tone))
			.mul(mix(dark, light, dapple.mul(0.7).add(fine.mul(0.3))))
			.mul(underside)
			.mul(foliageShade.mul(1.05).add(0.2))
			// Low leaves sit in the shade of the ones above: the outside of
			// the canopy is lit and the inside goes dark, which is most of
			// what makes a wall of foliage read as deep rather than flat.
			.mul(
				tslSmoothstep(0.3, 1, positionGeometry.y)
					.mul(0.45 + hollow)
					.add(0.8 - hollow)
			);
		const wood = texture(bark, uv().mul(barkRepeat)).rgb.mul(0.55);
		const present = motion.fade
			? tslSmoothstep(motion.fade, motion.fade - 30, positionWorld.distance(cameraPosition))
			: float(1);
		material.colorNode = vec4(
			mix(wood, leaf, foliageMask),
			mix(
				1,
				leafSample.a.mul(keepClosed).mul(coverage).mul(clearOfCamera).clamp(0, 1),
				foliageMask
			).mul(present)
		);
		material.positionNode = swayNode(
			time,
			noiseTexture,
			motion.sway,
			motion.flutter,
			motion.parts ? boat : undefined
		);
		return material;
	};

	/**
	 * The same tree, unlit, for taking the impostor pictures: only the
	 * colour that does not depend on where the sun or the camera is.
	 */
	const bakeMaterial = (
		bark: Texture,
		cards: Texture,
		tone: [number, number, number],
		barkRepeat: number,
		coverage: number
	) => {
		const material = new MeshBasicNodeMaterial();
		material.side = DoubleSide;
		material.alphaTest = 0.42;
		material.alphaToCoverage = true;
		material.fog = false;
		const leafSample = texture(cards, uv());
		const leaf = leafSample.rgb
			.mul(vec3(...tone))
			.mul(foliageShade.mul(1.05).add(0.2))
			.mul(tslSmoothstep(0.3, 1, positionGeometry.y).mul(0.45).add(0.8))
			.mul(0.85);
		const wood = texture(bark, uv().mul(barkRepeat)).rgb.mul(0.55);
		material.colorNode = vec4(
			mix(wood, leaf, foliageMask),
			mix(1, leafSample.a.mul(coverage).clamp(0, 1), foliageMask)
		);
		return material;
	};

	const placeTrees = (
		count: number,
		local: boolean,
		minScale: number,
		maxScale: number,
		seed: number,
		maxShore = Number.POSITIVE_INFINITY
	) => {
		const placed: TreePlacement[] = [];
		let tries = 0;
		while (placed.length < count && tries < count * 400) {
			tries++;
			// Only the band of forest that lines the water is ever seen, so
			// spend the instances there: dense at the bank, thinning inland.
			// The banks beside the camera get their own, denser share, which
			// is also the only share that needs to cast shadows.
			const x = local ? FOCUS.x - 75 + rand() * 150 : -340 + rand() * 700;
			const z = local ? FOCUS.z + 45 - rand() * 130 : 55 - rand() * 480;
			const s = shoreDistance(x, z);
			// Allow trees right down to the water's edge (s >= 0.45 m) for a lush, overhanging forest wall (reference stills 17-19, 26-27)
			if (s < 0.45 || s > maxShore || Math.hypot(x - 0.6, z - 14) < 17) continue;
			const nearCamera = Math.hypot(x - FOCUS.x, z - FOCUS.z) < 115;
			const depth = nearCamera ? 95 : 64;
			if (s > depth || rand() > (1 - s / depth) ** 0.58) continue;
			const y = terrainHeight(x, z);
			if (y > 72 || slopeAt(x, z) > 0.82) continue;
			// Clearings: skip where a low-frequency mask says so, except right on the shoreline or island.
			const onIsland = Math.hypot(x + 32, z + 146) < 28;
			if (!onIsland && vnoise(x * 0.03, z * 0.03, seed) < 0.14 && s > 12) continue;

			const size = lerp(minScale, maxScale, rand()) * (s < 6 ? 0.88 : 1);
			const yaw = rand() * Math.PI * 2;
			const sx = size * (0.85 + rand() * 0.3);
			const sz = size * (0.85 + rand() * 0.3);
			const shade = 0.7 + rand() * 0.55;
			const warm = rand();
			placed.push({
				x,
				y: y - 0.15,
				z,
				yaw,
				sx,
				sy: size,
				sz,
				r: shade * (0.8 + warm * 0.5),
				g: shade,
				b: shade * (0.95 - warm * 0.35),
				local,
			});
		}
		return placed;
	};

	/** Full-geometry trees at the given placements, sector-culled. */
	const treeMesh = (
		geometry: BufferGeometry,
		material: MeshLambertNodeMaterial,
		placements: TreePlacement[],
		shadows: boolean
	) => {
		const mesh = new InstancedMesh(geometry, material, placements.length);
		placements.forEach((tree, i) => {
			position.set(tree.x, tree.y, tree.z);
			quaternion.setFromAxisAngle(up, tree.yaw);
			scale.set(tree.sx, tree.sy, tree.sz);
			matrix.compose(position, quaternion, scale);
			mesh.setMatrixAt(i, matrix);
			tint.setRGB(tree.r, tree.g, tree.b);
			mesh.setColorAt(i, tint);
		});
		mesh.castShadow = shadows;
		mesh.receiveShadow = shadows;
		mesh.boundingSphere = computePlacementSphere(placements, 1.3);
		mesh.frustumCulled = placements.length > 0;
		meshes.push(mesh);
		return mesh;
	};

	// Several shapes per species, so neighbours are not identical.
	const coniferMaterial = treeMaterial(
		assets.barkFir,
		assets.firBough,
		[0.36, 0.6, 0.28],
		0.5,
		1.1
	);
	const broadleafMaterial = treeMaterial(
		assets.barkBroadleaf,
		assets.leafCluster,
		[0.7, 1, 0.45],
		0.6,
		1.35
	);
	const TONE: [number, number, number] = [0.7, 1, 0.45];
	const firs: [BufferGeometry, number, number, number, number][] = [
		[createConiferGeometry(11), counts.conifers * 0.4, 9, 17, 71],
		[createConiferGeometry(12), counts.conifers * 0.35, 8, 15, 73],
		[createConiferGeometry(13), counts.conifers * 0.25, 11, 19, 75],
	];
	// Only trees near the camera fall inside the sun's shadow map, so
	// only those are drawn into it.
	const firPlaced: TreePlacement[] = [];
	for (const [geometry, count, minScale, maxScale, seed] of firs) {
		for (const local of [true, false]) {
			const share = Math.round(count * (local ? 0.42 : 0.58));
			const placed = placeTrees(share, local, minScale, maxScale, seed + (local ? 0 : 100));
			if (trees.mode === "scan") firPlaced.push(...placed);
			else {
				for (const sector of sectorizePlacements(placed, local ? 4 : 6)) {
					treeMesh(geometry, coniferMaterial, sector, local);
				}
			}
		}
	}

	// Where the broadleaf trees stand is the same in every mode; what
	// differs is what is drawn there.
	// The last stand is a layer of small trees crowding the bank under the
	// big ones, so the crowns run together into one wall down to the water
	// instead of standing apart with forest floor showing between trunks.
	const broadleafStands: [number, number, number, number, number?][] = [
		[counts.broadleaf * 0.3, 7, 13, 72],
		[counts.broadleaf * 0.25, 8, 14, 74],
		[counts.broadleaf * 0.25, 6, 11, 76],
		[counts.broadleaf * 0.2, 7, 12, 78],
		[counts.broadleaf * 0.45, 3.2, 6.2, 79, 22],
	];
	const broadleafPlaced = broadleafStands.map(([count, minScale, maxScale, seed, maxShore]) =>
		[true, false].flatMap((local) =>
			placeTrees(
				Math.round(count * (local ? 0.42 : 0.58)),
				local,
				minScale,
				maxScale,
				seed + (local ? 0 : 100),
				maxShore
			)
		)
	);

	// The full-detail trees that stand nearest the camera, each with the
	// material that draws it and its impostor pictures; empty in `cards` mode.
	interface Hero {
		geometry: BufferGeometry;
		material: MeshLambertNodeMaterial;
		atlas: ImpostorAtlas;
	}
	interface TreeSource {
		geometry: BufferGeometry;
		leaves: Texture;
		tone: [number, number, number];
		coverage: number;
	}
	// How far back from the water a tree still counts as lining it, and how
	// close the camera comes before its real geometry is drawn. Phones keep
	// the cards, and so do the banks beside the dock, which have the
	// nearest trees in full already and the densest planting.
	const FRONT_DEPTH = 7;
	const FRONT_REACH = trees.lite ? 0 : 36;
	let heroKinds: Hero[] = [];
	let firKinds: Hero[] = [];
	const look = { time, noiseTexture, atmosphere, dark: 0.6, light: 1.35 };
	/**
	 * Full-detail trees, plus a card for each that only the sun and the
	 * water's mirror see: they are spared the heavy geometry, and the
	 * main view never shows the card.
	 */
	const heroMesh = (hero: Hero, placements: TreePlacement[]) => {
		const mesh = treeMesh(hero.geometry, hero.material, placements, true);
		mesh.castShadow = false;
		mesh.userData.mainViewOnly = true;
		const standIn = createImpostorMesh(hero.atlas, placements, look);
		standIn.castShadow = true;
		standIn.userData.standIn = true;
		meshes.push(standIn);
		return mesh;
	};
	/**
	 * Plant one kind of tree: the nearest few placements get the real
	 * geometry, the rest get cards showing pictures of it.
	 */
	const plantHeroes = (
		sources: TreeSource[],
		bark: Texture,
		barkRepeat: number,
		placements: TreePlacement[],
		heroCount: number
	) => {
		if (sources.length === 0) throw new Error("The scanned trees are not loaded");
		const kinds = sources.map((source): Hero => {
			const picture = bakeMaterial(bark, source.leaves, source.tone, barkRepeat, source.coverage);
			const atlas = bakeImpostor(trees.renderer, source.geometry, picture);
			picture.dispose();
			atlases.push(atlas);
			return {
				geometry: source.geometry,
				material: treeMaterial(
					bark,
					source.leaves,
					source.tone,
					0.6,
					1.35,
					barkRepeat,
					source.coverage
				),
				atlas,
			};
		});
		// Nearest first; the first few get the real thing.
		const all = placements
			.map((tree) => ({ tree, distance: Math.hypot(tree.x - CAMERA.x, tree.z - CAMERA.z) }))
			.sort((a, b) => a.distance - b.distance);
		const heroes = all.filter((entry, i) => i < heroCount && entry.distance < 80);
		const others = all.slice(heroes.length);
		// The trees that line the water are the ones the boat passes close
		// to: each of those has the real geometry too, drawn only while the
		// camera is near, when its card folds away. The mirror and the sun
		// keep seeing a card throughout.
		const lining = (entry: (typeof all)[number]) =>
			FRONT_REACH > 0 &&
			!entry.tree.local &&
			!besideDock(entry.tree.x, entry.tree.z) &&
			shoreDistance(entry.tree.x, entry.tree.z) < FRONT_DEPTH;
		const front = others.filter(lining);
		const rest = others.filter((entry) => !lining(entry));
		kinds.forEach((hero, v) => {
			const mine = (list: typeof all) =>
				list.filter((_, i) => i % kinds.length === v).map((entry) => entry.tree);
			heroMesh(hero, mine(heroes));
			const lined = mine(front);
			if (lined.length > 0) {
				const real = treeMesh(hero.geometry, hero.material, lined, false);
				real.name = "waterline-tree";
				real.userData.mainViewOnly = true;
				real.userData.within = FRONT_REACH;
				// One mesh of each, not one per sector: there are few enough of
				// these that the extra draws cost more than the culling saves.
				const cards = createImpostorMesh(hero.atlas, lined, {
					...look,
					hideWithin: FRONT_REACH,
				});
				cards.name = "waterline-tree-card";
				cards.userData.mainViewOnly = true;
				meshes.push(cards);
				const standIn = createImpostorMesh(hero.atlas, lined, look);
				standIn.name = "waterline-tree-card";
				standIn.userData.standIn = true;
				meshes.push(standIn);
			}
			for (const local of [true, false]) {
				const subset = mine(rest).filter((tree) => tree.local === local);
				for (const sector of sectorizePlacements(subset, local ? 4 : 6)) {
					const cards = createImpostorMesh(hero.atlas, sector, look);
					cards.castShadow = local;
					cards.receiveShadow = local;
					meshes.push(cards);
				}
			}
		});
		return kinds;
	};
	if (trees.mode === "cards") {
		const shapes: CrownShape[] = [
			{ fork: 0.36, spread: 0.3, lobes: 5 },
			{ fork: 0.48, spread: 0.24, lobes: 4 },
			{ fork: 0.28, spread: 0.36, lobes: 6 },
			{ fork: 0.42, spread: 0.2, lobes: 3 },
		];
		const crowns = shapes.map((shape, i) => createBroadleafGeometry(41 + i, shape));
		broadleafPlaced.forEach((stand, i) => {
			const geometry = crowns[i % crowns.length];
			for (const local of [true, false]) {
				const subset = stand.filter((tree) => tree.local === local);
				for (const sector of sectorizePlacements(subset, local ? 4 : 6)) {
					treeMesh(geometry, broadleafMaterial, sector, local);
				}
			}
		});
	} else {
		const sources: TreeSource[] =
			trees.mode === "scan"
				? assets.scanTrees
				: [
						{ clear: 0.45, splay: 0.85, wander: 0.3, lean: 0.06 },
						{ clear: 0.6, splay: 0.65, wander: 0.24, lean: -0.1 },
						{ clear: 0.3, splay: 1.05, wander: 0.36, lean: 0.12 },
					].map((shape, i) => ({
						geometry: createGrownBroadleafGeometry(51 + i, shape),
						leaves: assets.leafCluster,
						tone: TONE,
						coverage: 1,
					}));
		const scan = trees.mode === "scan";
		heroKinds = plantHeroes(
			sources,
			assets.barkBroadleaf,
			scan ? 5 : 1,
			broadleafPlaced.flat(),
			scan ? (trees.lite ? 3 : 8) : trees.lite ? 30 : 90
		);
		if (scan) {
			firKinds = plantHeroes(assets.scanFirs, assets.barkFir, 5, firPlaced, trees.lite ? 2 : 6);
		}
	}
	// ── Willows leaning out over the water near the camera ──
	const willowMaterial = treeMaterial(
		assets.barkBroadleaf,
		assets.leafCluster,
		[0.72, 1, 0.36],
		0.7,
		1.5
	);
	// With real trees to hand, the bank trees are those, tipped toward
	// the water; otherwise the card willow, which has its lean built in.
	// With real trees to hand, the bank trees are those, tipped toward
	// the water; otherwise the card willow, which has its lean built in.
	const leaning = heroKinds.length > 0;
	const lean = new Quaternion();
	const bankTrees: { matrix: Matrix4; placement: TreePlacement }[] = [];
	let willowTries = 0;
	while (bankTrees.length < counts.willows && willowTries < counts.willows * 4000) {
		willowTries++;
		const x = FOCUS.x - 70 + rand() * 140;
		const z = FOCUS.z + 38 - rand() * 110;
		const s = shoreDistance(x, z);
		if (s < 0.6 || s > 2.6 || Math.hypot(x - 0.6, z - 14) < 14) continue;
		// Lean toward the water: down the slope of the shore distance.
		const gx = shoreDistance(x + 1, z) - shoreDistance(x - 1, z);
		const gz = shoreDistance(x, z + 1) - shoreDistance(x, z - 1);
		const size = 9 + rand() * 5;
		position.set(x, terrainHeight(x, z) - 0.2, z);
		const turn = (rand() - 0.5) * 0.5;
		let yaw = Math.atan2(gz, -gx) + turn;
		quaternion.setFromAxisAngle(up, yaw);
		if (leaning) {
			const toWater = new Vector3(-gx, 0, -gz).normalize();
			yaw = Math.atan2(toWater.x, toWater.z) + turn;
			quaternion.setFromAxisAngle(up, yaw);
			lean.setFromAxisAngle(new Vector3().crossVectors(up, toWater).normalize(), 0.22);
			quaternion.premultiply(lean);
		}
		const tall = size * (0.9 + rand() * 0.2);
		scale.set(size, tall, size);
		const shade = 0.85 + rand() * 0.35;
		bankTrees.push({
			matrix: new Matrix4().compose(position, quaternion, scale),
			placement: {
				x,
				y: position.y,
				z,
				yaw,
				sx: size,
				sy: tall,
				sz: size,
				r: shade,
				g: shade,
				b: shade * 0.85,
				local: true,
			},
		});
	}
	if (leaning) {
		heroKinds.forEach((hero, v) => {
			const mine = bankTrees.filter((_, i) => i % heroKinds.length === v);
			const mesh = heroMesh(
				hero,
				mine.map((tree) => tree.placement)
			);
			// The same trees, tipped.
			mine.forEach((tree, i) => {
				mesh.setMatrixAt(i, tree.matrix);
			});
		});
	} else {
		const willows = treeMesh(
			createWillowGeometry(77),
			willowMaterial,
			bankTrees.map((tree) => tree.placement),
			true
		);
		bankTrees.forEach((tree, i) => {
			willows.setMatrixAt(i, tree.matrix);
		});
	}

	// ── Single-card firs on the far slopes ──────────────────
	// The real trees stop a little way behind the shore; these carry the
	// forest up the mountains and give the ridgelines a ragged edge.
	const slopePlaced: TreePlacement[] = [];
	let slopeTries = 0;
	while (slopePlaced.length < counts.slopeTrees && slopeTries < counts.slopeTrees * 60) {
		slopeTries++;
		const angle = rand() * Math.PI * 2;
		const radius = 300 + rand() ** 0.8 * 900;
		const x = FOCUS.x + Math.cos(angle) * radius;
		const z = FOCUS.z + Math.sin(angle) * radius;
		// Nothing behind the camera is ever seen.
		if (z > 120) continue;
		if (shoreDistance(x, z) < 40) continue;
		const y = terrainHeight(x, z);
		if (y < 6 || y > 165 || slopeAt(x, z) > 1.15) continue;
		if (vnoise(x * 0.012, z * 0.012, 131) < 0.28) continue;
		const size = 16 + rand() * 14;
		const yaw = rand() * Math.PI;
		const shade = 0.6 + rand() * 0.5;
		slopePlaced.push({
			x,
			y: y - 1,
			z,
			yaw,
			sx: size,
			sy: size,
			sz: size,
			r: shade * (0.85 + rand() * 0.3),
			g: shade,
			b: shade * 0.9,
			local: false,
		});
	}
	if (firKinds.length > 0) {
		// Pictures of the scanned firs, partitioned into 6 angular sectors for frustum culling.
		firKinds.forEach((kind, v) => {
			const subset = slopePlaced.filter((_, i) => i % firKinds.length === v);
			for (const sector of sectorizePlacements(subset, 6)) {
				meshes.push(createImpostorMesh(kind.atlas, sector, look));
			}
		});
	} else {
		const slopeMaterial = treeMaterial(
			assets.barkFir,
			assets.firTree,
			[0.36, 0.6, 0.28],
			0.45,
			1.0
		);
		const impostorGeo = createImpostorGeometry();
		const scaledSlopes = slopePlaced.map((tree) => ({
			...tree,
			sx: tree.sx * 0.55,
			sz: tree.sz * 0.55,
		}));
		for (const sector of sectorizePlacements(scaledSlopes, 6)) {
			const slopeTrees = treeMesh(impostorGeo, slopeMaterial, sector, false);
			slopeTrees.receiveShadow = false;
		}
	}

	// ── Fallen logs at the water's edge ─────────────────────
	const logs = new InstancedMesh(createLogGeometry(), coniferMaterial, counts.logs);
	let logCount = 0;
	let logTries = 0;
	const tilt = new Quaternion();
	while (logCount < counts.logs && logTries < counts.logs * 4000) {
		logTries++;
		const x = FOCUS.x - 60 + rand() * 120;
		const z = FOCUS.z + 34 - rand() * 100;
		const s = shoreDistance(x, z);
		if (s < -2.2 || s > 0.8 || Math.hypot(x - 0.6, z - 14) < 9) continue;
		const length = 4 + rand() * 5;
		// Half in the water: lying on the bed where it is shallow, afloat beyond.
		position.set(x, Math.max(terrainHeight(x, z) + 0.12, -0.05), z);
		quaternion.setFromAxisAngle(up, rand() * Math.PI * 2);
		tilt.setFromAxisAngle(new Vector3(0, 0, 1), (rand() - 0.5) * 0.12);
		quaternion.multiply(tilt);
		scale.set(length, length * 0.75, length * 0.75);
		matrix.compose(position, quaternion, scale);
		logs.setMatrixAt(logCount, matrix);
		const shade = 0.7 + rand() * 0.4;
		tint.setRGB(shade, shade * 0.95, shade * 0.85);
		logs.setColorAt(logCount, tint);
		logCount++;
	}
	logs.count = logCount;
	logs.castShadow = true;
	logs.receiveShadow = true;
	computeInstancedBounds(logs, 0.7);
	meshes.push(logs);

	// ── Lily pads in the sheltered shallows ─────────────────
	const padGeometry = new CircleGeometry(1, 14, 0.22, Math.PI * 2 - 0.44);
	padGeometry.rotateX(-Math.PI / 2);
	const padMaterial = new MeshStandardNodeMaterial();
	padMaterial.roughness = 0.45;
	padMaterial.colorNode = mix(vec3(0.05, 0.13, 0.03), vec3(0.13, 0.26, 0.06), noise(0.7).r);
	const pads = new InstancedMesh(padGeometry, padMaterial, counts.lilyPads);
	let padCount = 0;
	let padTries = 0;
	while (padCount < counts.lilyPads && padTries < counts.lilyPads * 400) {
		padTries++;
		const x = FOCUS.x - 60 + rand() * 120;
		const z = FOCUS.z + 34 - rand() * 100;
		const s = shoreDistance(x, z);
		if (s < -8 || s > -1.2) continue;
		if (vnoise(x * 0.14, z * 0.14, 141) < 0.66) continue;
		const size = 0.11 + rand() * 0.17;
		position.set(x, 0.012 + rand() * 0.004, z);
		quaternion.setFromAxisAngle(up, rand() * Math.PI * 2);
		scale.set(size, 1, size);
		matrix.compose(position, quaternion, scale);
		pads.setMatrixAt(padCount, matrix);
		const shade = 0.75 + rand() * 0.5;
		tint.setRGB(shade * (0.9 + rand() * 0.3), shade, shade * 0.8);
		pads.setColorAt(padCount, tint);
		padCount++;
	}
	pads.count = padCount;
	pads.receiveShadow = true;
	computeInstancedBounds(pads, 1.1);
	meshes.push(pads);
	// And rafts of them in the sheltered shallows round the rest of the
	// lake. Their own random stream, so adding them moves nothing else.
	{
		const padRand = mulberry32(6203);
		const total = Math.round(counts.lilyPads * 2.5);
		const rafts = new InstancedMesh(padGeometry, padMaterial, total);
		let placed = 0;
		let tries = 0;
		while (placed < total && tries < total * 3000) {
			tries++;
			const x = -340 + padRand() * 700;
			const z = 55 - padRand() * 480;
			if (Math.abs(x - FOCUS.x) < 60 && z < FOCUS.z + 34 && z > FOCUS.z - 66) continue;
			const s = shoreDistance(x, z);
			if (s < -9 || s > -1.2) continue;
			// A raft in one bay, none in the next.
			if (vnoise(x * 0.022, z * 0.022, 149) < 0.56) continue;
			if (vnoise(x * 0.14, z * 0.14, 141) < 0.5) continue;
			const size = 0.11 + padRand() * 0.17;
			position.set(x, 0.012 + padRand() * 0.004, z);
			quaternion.setFromAxisAngle(up, padRand() * Math.PI * 2);
			scale.set(size, 1, size);
			matrix.compose(position, quaternion, scale);
			rafts.setMatrixAt(placed, matrix);
			const shade = 0.75 + padRand() * 0.5;
			tint.setRGB(shade * (0.9 + padRand() * 0.3), shade, shade * 0.8);
			rafts.setColorAt(placed, tint);
			placed++;
		}
		rafts.name = "lily-raft";
		rafts.count = placed;
		computeInstancedBounds(rafts, 1.1);
		meshes.push(rafts);
	}

	// ── The character of each stretch of bank ───────────────
	// A real shore is not one hedge: thickets alternate with open bank
	// where stones, driftwood and herbs show. These slow masks decide which
	// is which, and what grows there, so each stretch differs from the next.
	/** 0 where the bank is open, 1 where it is a thicket; about 35 m across. */
	const thicket = (x: number, z: number) => vnoise(x * 0.028, z * 0.028, 911);
	/** Which plants a stretch favours; about 50 m across. */
	const flora = (x: number, z: number) => vnoise(x * 0.02, z * 0.02, 388);
	const OPEN = 0.36;
	const DENSE = 0.6;
	/** The direction of open water from a point on the bank. */
	const towardWater = new Vector3();
	const waterward = (x: number, z: number) =>
		towardWater
			.set(
				-(shoreDistance(x + 1, z) - shoreDistance(x - 1, z)),
				0,
				-(shoreDistance(x, z + 1) - shoreDistance(x, z - 1))
			)
			.normalize();
	/** Anywhere round the lake, or (local) on the banks beside the dock. */
	const lakeSpot = (random: () => number, local: boolean) => ({
		x: local ? FOCUS.x - 80 + random() * 160 : -340 + random() * 700,
		z: local ? FOCUS.z + 45 - random() * 135 : 55 - random() * 480,
	});

	// ── Shrubs ──────────────────────────────────────────────
	// Thickets, mounds, sprawlers and saplings (shore-plants.ts), each
	// drawn at its true size. In a thicket they stand to the water's edge
	// and lean out over it; elsewhere they grow in clumps, back from the
	// water, with open bank between. Their own random stream.
	// A shrub a hundred and thirty metres off is a few pixels of green
	// against the forest behind it, and a herb at ninety is less: beyond
	// those they are not drawn, having thinned away over the last 30 m.
	const SHRUB_REACH = 110;
	const HERB_REACH = 75;
	const shrubRand = mulberry32(9151);
	const shrubMaterial = treeMaterial(
		assets.barkBroadleaf,
		assets.sprigs,
		[0.36, 0.58, 0.2],
		0.5,
		1.1,
		0.2,
		1.15,
		0.3,
		{ sway: 0.011, flutter: 0.006, fade: SHRUB_REACH }
	);
	const shrubShapes = createShrubGeometries();
	const habits = ["upright", "mound", "sprawler", "sapling"] as const;
	const leanOut = new Quaternion();
	for (const local of [true, false]) {
		// How deep a band of understorey to fill behind the waterline.
		const band = local ? 40 : 22;
		const share = Math.round(counts.bushes * (local ? 0.2 : 0.8));
		const planted = shrubShapes.map(() => ({ matrices: [] as number[], tints: [] as number[] }));
		let shrubCount = 0;
		let shrubTries = 0;
		while (shrubCount < share && shrubTries < share * (local ? 300 : 900)) {
			shrubTries++;
			const { x, z } = lakeSpot(shrubRand, local);
			if (!local && besideDock(x, z)) continue;
			const s = shoreDistance(x, z);
			if (s < 0.3 || s > band) continue;
			// Thickest near the edge, thinning into the forest behind.
			if (shrubRand() > (1 - s / band) ** 0.55) continue;
			if (Math.hypot(x - 0.6, z - 14) < 9) continue;
			const dense = thicket(x, z);
			const front = s < 7;
			if (front) {
				if (dense < OPEN) {
					// Open bank: the odd shrub on its own, clear of the water.
					if (s < 1.6 || shrubRand() > 0.16) continue;
				} else if (dense < DENSE) {
					// Clumps with gaps between, a pace or two back.
					if (s < 0.9 || vnoise(x * 0.19, z * 0.19, 57) < 0.42) continue;
				}
			} else if (vnoise(x * 0.11, z * 0.11, 57) < 0.24) continue;
			const y = terrainHeight(x, z);
			if (y > 60 || slopeAt(x, z) > 0.95) continue;

			// What grows here: willow thickets on some stretches, red-stemmed
			// brush on others, mounds in the shade behind, saplings anywhere
			// they have room.
			const taste = flora(x, z);
			const weights = [
				0.3 + Math.max(0, taste - 0.45) * 3.2,
				front ? 0.26 : 0.8,
				0.16 + Math.max(0, 0.5 - taste) * 2.6,
				s > 1.8 ? 0.14 : 0,
			];
			let roll = shrubRand() * (weights[0] + weights[1] + weights[2] + weights[3]);
			let habit = 0;
			while (habit < 3 && roll > weights[habit]) roll -= weights[habit++];
			const choices = shrubShapes
				.map((shape, i) => ({ shape, i }))
				.filter((entry) => entry.shape.habit === habits[habit]);
			const shape = choices[Math.floor(shrubRand() * choices.length)].i;

			// Close to true size where it can be seen; the back rows, half
			// hidden, are grown on a little to fill the shade with fewer plants.
			const size = (0.84 + shrubRand() * 0.36) * (front ? 1 : 1.15 + shrubRand() * 0.4);
			position.set(x, Math.max(y, 0) - 0.05, z);
			quaternion.setFromAxisAngle(up, shrubRand() * Math.PI * 2);
			if (s < 2.6 && habit !== 3) {
				// Lean out over the water, toward the light.
				leanOut.setFromAxisAngle(
					new Vector3().crossVectors(up, waterward(x, z)).normalize(),
					0.1 + shrubRand() * 0.24
				);
				quaternion.premultiply(leanOut);
			}
			scale.set(
				size * (0.92 + shrubRand() * 0.16),
				size * (0.9 + shrubRand() * 0.2),
				size * (0.92 + shrubRand() * 0.16)
			);
			matrix.compose(position, quaternion, scale);
			planted[shape].matrices.push(...matrix.elements);
			const shade = 0.68 + shrubRand() * 0.46;
			const warm = shrubRand();
			// Brush runs olive and bronze; willow and alder a cooler green.
			const bronze = habit === 2 ? 0.16 : 0;
			planted[shape].tints.push(
				shade * (0.84 + warm * 0.34 + bronze),
				shade,
				shade * (0.9 - warm * 0.3 - bronze)
			);
			shrubCount++;
		}
		planted.forEach((group, i) => {
			const count = group.tints.length / 3;
			if (count === 0) return;
			const mesh = new InstancedMesh(shrubShapes[i].geometry, shrubMaterial, count);
			mesh.name = "shrub";
			mesh.userData.within = SHRUB_REACH;
			mesh.instanceMatrix.array.set(group.matrices);
			for (let k = 0; k < count; k++) {
				mesh.setColorAt(
					k,
					tint.setRGB(group.tints[k * 3], group.tints[k * 3 + 1], group.tints[k * 3 + 2])
				);
			}
			// Only the saplings throw shade worth drawing; the rest stand in
			// the trees' shadow as it is.
			mesh.castShadow = local && shrubShapes[i].habit === "sapling";
			mesh.receiveShadow = local;
			computeInstancedBounds(mesh, 3.2);
			meshes.push(mesh);
		});
	}

	// ── Herbs ───────────────────────────────────────────────
	// Nettles, flowering stems and seed heads in beds along the bank, most
	// of all where it is open: the ground layer between the stones.
	{
		const herbRand = mulberry32(9277);
		const herbMaterial = treeMaterial(
			assets.barkBroadleaf,
			assets.sprigs,
			[0.46, 0.62, 0.3],
			0.6,
			1.1,
			0.2,
			1.15,
			0.1,
			{ sway: 0.05, flutter: 0.01, parts: true, fade: HERB_REACH }
		);
		const herbShapes = createHerbGeometries();
		for (const local of [true, false]) {
			const share = Math.round(counts.herbs * (local ? 0.2 : 0.8));
			const herbMeshes = herbShapes.map(
				(geometry) => new InstancedMesh(geometry, herbMaterial, Math.ceil(share / 2))
			);
			const fill = herbMeshes.map(() => 0);
			let herbCount = 0;
			let tries = 0;
			while (herbCount < share && tries < share * 900) {
				tries++;
				const { x, z } = lakeSpot(herbRand, local);
				if (!local && besideDock(x, z)) continue;
				const s = shoreDistance(x, z);
				if (s < 0.25 || s > (local ? 14 : 6)) continue;
				if (Math.hypot(x - 0.6, z - 14) < 6) continue;
				// Beds, with bare ground between; thin under the thickets.
				if (vnoise(x * 0.15, z * 0.15, 419) < (thicket(x, z) > DENSE ? 0.58 : 0.36)) continue;
				if (slopeAt(x, z) > 0.8) continue;
				// One kind to a bed, more or less: the beds are bigger than the plants.
				const kind = vnoise(x * 0.06, z * 0.06, 523) * 0.999 + (herbRand() - 0.5) * 0.12;
				const shape = Math.min(
					herbShapes.length - 1,
					Math.max(0, Math.floor(kind * herbShapes.length))
				);
				if (fill[shape] >= herbMeshes[shape].instanceMatrix.count) continue;
				const size = 0.8 + herbRand() * 0.5;
				position.set(x, terrainHeight(x, z), z);
				quaternion.setFromAxisAngle(up, herbRand() * Math.PI * 2);
				scale.set(size, size * (0.9 + herbRand() * 0.25), size);
				matrix.compose(position, quaternion, scale);
				herbMeshes[shape].setMatrixAt(fill[shape], matrix);
				const shade = 0.78 + herbRand() * 0.4;
				tint.setRGB(shade * (0.92 + herbRand() * 0.16), shade, shade * 0.92);
				herbMeshes[shape].setColorAt(fill[shape], tint);
				fill[shape]++;
				herbCount++;
			}
			herbMeshes.forEach((mesh, i) => {
				mesh.name = "herb";
				mesh.userData.within = HERB_REACH;
				// Too small to find in the water's reflection.
				mesh.userData.mainViewOnly = true;
				mesh.count = fill[i];
				mesh.receiveShadow = local;
				computeInstancedBounds(mesh, 1.6);
				meshes.push(mesh);
			});
		}
	}

	// ── Rocks along the near shoreline ──────────────────────
	const rockMaterial = new MeshStandardNodeMaterial();
	rockMaterial.roughness = 0.85;
	rockMaterial.normalMap = assets.rocks.normalMap;
	// Wet and glossy just above the waterline.
	const splash = tslSmoothstep(0.32, 0.04, positionWorld.y).mul(
		tslSmoothstep(-0.1, 0, positionWorld.y)
	);
	rockMaterial.roughnessNode = mix(
		assets.rocks.roughnessMap ? texture(assets.rocks.roughnessMap, uv()).g : 0.85,
		0.18,
		splash
	);
	const wetRock = tslSmoothstep(0.22, 0.02, positionWorld.y).mul(0.5);
	const sunk = tslSmoothstep(0.0, -0.8, positionWorld.y);
	// Pale granite/river stone with lush olive-sage moss caps (matching reference stills 01 & 06)
	const scanned = texture(assets.rocks.map, uv()).rgb;
	// Weathered grey stone, not bleached: the scan keeps some of its own
	// colour, and lichen speckles the faces.
	const stone = mix(scanned, vec3(scanned.dot(vec3(0.3333))), 0.55)
		.mul(vec3(1.22, 1.26, 1.2))
		.mul(noise(1.3).g.mul(0.35).add(0.8));
	// Moss over anything that faces even partly upward, thickest in a band
	// just above the waterline where the spray keeps it damp.
	const mossy = tslSmoothstep(0.08, 0.62, normalWorld.y)
		.mul(tslSmoothstep(0.02, 0.18, positionWorld.y))
		.mul(
			tslSmoothstep(
				0.22,
				0.52,
				noise(3.8).r.add(tslSmoothstep(0.9, 0.15, positionWorld.y).mul(0.22))
			)
		);
	const moss = mix(vec3(0.06, 0.11, 0.03), vec3(0.15, 0.23, 0.06), noise(0.9).r);
	const dressed = mix(stone, moss, mossy.mul(0.92));
	rockMaterial.colorNode = mix(
		dressed.mul(wetRock.oneMinus()),
		vec3(0.13, 0.19, 0.09),
		sunk.mul(0.74)
	);

	const rockShapes = assets.rocks.geometries;
	// Two sets: the banks round the camera, and a thinner line of stones
	// and boulders along every other shore, so the drive never passes a
	// bare bank. Separate sets keep the near one's bounds tight for culling.
	for (const local of [true, false]) {
		const share = Math.round(counts.rocks * (local ? 0.5 : 0.5));
		const rockMeshes = rockShapes.map(
			(geometry) => new InstancedMesh(geometry, rockMaterial, Math.ceil(share / rockShapes.length))
		);
		const rockFill = rockMeshes.map(() => 0);
		let rockCount = 0;
		let rockTries = 0;
		while (rockCount < share && rockTries < share * (local ? 80 : 400)) {
			rockTries++;
			const x = local ? FOCUS.x + (rand() - 0.5) * 120 : -340 + rand() * 700;
			const z = local ? FOCUS.z + 30 - rand() * 130 : 55 - rand() * 480;
			// Keep boulders out of the immediate foreground lens corners (< 11 m from camera at 0.45, 11.8)
			if (Math.hypot(x - 0.45, z - 11.8) < 11.2) continue;
			if (!local && Math.abs(x - FOCUS.x) < 60 && z < FOCUS.z + 30 && z > FOCUS.z - 100) continue;
			const s = shoreDistance(x, z);
			// Every eighth rock is a boulder, and those may sit further from
			// the waterline than the small ones.
			const boulder = rockCount % 8 === 0;
			if (s < -3.5 || s > (boulder ? 9 : 2.5)) continue;
			// Cluster rocks instead of spreading them evenly.
			if (vnoise(x * 0.09, z * 0.09, 81) < 0.42) continue;
			const shape = rockCount % rockShapes.length;
			const size = boulder ? 1.6 + rand() * 1.7 : 0.22 + rand() ** 2.2 * 1.15;
			// Settle them into the bed: a rock sits half-buried, not perched.
			position.set(x, terrainHeight(x, z) - size * 0.12, z);
			quaternion.setFromAxisAngle(up, rand() * Math.PI * 2);
			scale.set(
				size * (0.85 + rand() * 0.4),
				size * (0.75 + rand() * 0.45),
				size * (0.85 + rand() * 0.4)
			);
			matrix.compose(position, quaternion, scale);
			rockMeshes[shape].setMatrixAt(rockFill[shape], matrix);
			const shade = 0.8 + rand() * 0.35;
			tint.setRGB(shade, shade, shade * 0.97);
			rockMeshes[shape].setColorAt(rockFill[shape], tint);
			rockFill[shape]++;
			rockCount++;
		}
		rockMeshes.forEach((mesh, i) => {
			mesh.count = rockFill[i];
			mesh.castShadow = local;
			mesh.receiveShadow = true;
			computeInstancedBounds(mesh, 1.4);
			meshes.push(mesh);
		});
	}

	// ── Snags: dead trunks standing in the shallows ─────────
	// Drowned trees at the water's edge, silvered where they are dry, mossy
	// where the spray keeps them damp, and green with algae below. They
	// stand inshore of where the hull can reach, since nothing stops the
	// boat driving through one. Their own random stream, so adding them
	// moves nothing else.
	const snagRand = mulberry32(7331);
	const snagMaterial = new MeshStandardNodeMaterial();
	const snagBark = texture(assets.barkFir, uv()).rgb;
	const deadWood = mix(snagBark, vec3(snagBark.dot(vec3(0.3333))), 0.72)
		.mul(vec3(2.1, 2.0, 1.82))
		.mul(noise(0.7).g.mul(0.45).add(0.7));
	// Moss: thick in the damp metre above the water, in patches higher up,
	// and on whatever faces the sky.
	const snagMossy = tslSmoothstep(
		0.5,
		0.72,
		noise(1.1)
			.r.add(tslSmoothstep(0.1, 0.9, normalWorld.y).mul(0.4))
			.add(tslSmoothstep(1.1, 0.1, positionWorld.y).mul(0.34))
	).mul(tslSmoothstep(0.0, 0.1, positionWorld.y));
	const snagMoss = mix(vec3(0.06, 0.12, 0.03), vec3(0.2, 0.31, 0.07), noise(0.45).r);
	const snagWet = tslSmoothstep(0.3, 0.02, positionWorld.y);
	const snagSunk = tslSmoothstep(0.02, -0.5, positionWorld.y);
	snagMaterial.colorNode = mix(
		mix(deadWood, snagMoss, snagMossy.mul(0.94)).mul(snagWet.mul(0.45).oneMinus()),
		mix(vec3(0.07, 0.12, 0.05), vec3(0.13, 0.19, 0.08), noise(0.6).g),
		snagSunk.mul(0.85)
	);
	snagMaterial.roughnessNode = mix(
		float(0.92),
		float(0.3),
		snagWet.mul(tslSmoothstep(-0.1, 0, positionWorld.y))
	);
	const snagShapes = [311, 547, 829].map(createSnagGeometry);
	const snagTilt = new Quaternion();
	const snagAxis = new Vector3();
	for (const local of [true, false]) {
		const share = Math.round(counts.snags * (local ? 0.3 : 0.7));
		const snagMeshes = snagShapes.map(
			(geometry) => new InstancedMesh(geometry, snagMaterial, Math.ceil(share / snagShapes.length))
		);
		const snagFill = snagMeshes.map(() => 0);
		let snagCount = 0;
		let tries = 0;
		while (snagCount < share && tries < share * 600) {
			tries++;
			const cx = local ? FOCUS.x + (snagRand() - 0.5) * 130 : -340 + snagRand() * 700;
			const cz = local ? FOCUS.z + 30 - snagRand() * 130 : 55 - snagRand() * 480;
			if (!local && Math.abs(cx - FOCUS.x) < 65 && cz < FOCUS.z + 30 && cz > FOCUS.z - 100)
				continue;
			const cs = shoreDistance(cx, cz);
			if (cs < -2 || cs > -0.7) continue;
			// Clear of the opening view's foreground and of the mooring.
			if (Math.hypot(cx - 0.45, cz - 11.8) < 12 || Math.hypot(cx + 5.5, cz + 7) < 9) continue;
			// In ones, twos and threes, with long stretches of bank between.
			if (vnoise(cx * 0.03, cz * 0.03, 211) < 0.5) continue;
			const group = 1 + Math.floor(snagRand() * 2.6);
			for (let g = 0; g < group && snagCount < share; g++) {
				const a = snagRand() * Math.PI * 2;
				const d = g === 0 ? 0 : 0.9 + snagRand() * 2.2;
				const x = cx + Math.cos(a) * d;
				const z = cz + Math.sin(a) * d;
				const s = shoreDistance(x, z);
				if (s < -2.1 || s > -0.4) continue;
				const shape = snagCount % snagShapes.length;
				const bed = terrainHeight(x, z);
				// Most are stumps a metre or so proud of the water; a few stand tall.
				const proud = 0.6 + snagRand() ** 2.2 * 3.4;
				const tall = proud - bed + 0.35;
				const girth = (0.11 + snagRand() * 0.13 + proud * 0.025) / 0.05;
				position.set(x, bed - 0.35, z);
				snagAxis.set(Math.cos(a * 1.7), 0, Math.sin(a * 1.7));
				snagTilt.setFromAxisAngle(snagAxis, (snagRand() - 0.5) * 0.5);
				quaternion.setFromAxisAngle(up, snagRand() * Math.PI * 2).premultiply(snagTilt);
				scale.set(girth, tall, girth);
				matrix.compose(position, quaternion, scale);
				snagMeshes[shape].setMatrixAt(snagFill[shape], matrix);
				const shade = 0.75 + snagRand() * 0.4;
				tint.setRGB(shade, shade * 0.98, shade * 0.94);
				snagMeshes[shape].setColorAt(snagFill[shape], tint);
				snagFill[shape]++;
				snagCount++;
			}
		}
		snagMeshes.forEach((mesh, i) => {
			mesh.count = snagFill[i];
			mesh.castShadow = local;
			mesh.receiveShadow = true;
			computeInstancedBounds(mesh, 1.15);
			meshes.push(mesh);
		});
	}

	// ── Fallen wood round the whole lake ────────────────────
	// Scanned trunks lying half in the water, stumps on the bank and
	// driftwood stranded along the waterline: most of it where the bank is
	// open, in ones and twos, so that a stretch of shore has landmarks of
	// its own. Their own random stream.
	{
		const woodRand = mulberry32(9391);
		const woodMaterial = (set: typeof assets.log, tone: number) => {
			const material = new MeshStandardNodeMaterial();
			material.normalMap = set.normalMap;
			const scanned = texture(set.map, uv()).rgb;
			// Weathered: greyer than the scan, as dead wood is beside water.
			const weathered = mix(scanned, vec3(scanned.dot(vec3(0.3333))), 0.45)
				.mul(tone)
				.mul(noise(0.9).g.mul(0.4).add(0.75));
			material.colorNode = mix(
				mix(weathered, snagMoss, snagMossy.mul(0.8)).mul(snagWet.mul(0.5).oneMinus()),
				mix(vec3(0.07, 0.12, 0.05), vec3(0.13, 0.19, 0.08), noise(0.6).g),
				snagSunk.mul(0.85)
			);
			material.roughnessNode = mix(
				float(0.9),
				float(0.3),
				snagWet.mul(tslSmoothstep(-0.1, 0, positionWorld.y))
			);
			// Nothing moves it, but it is culled on the GPU like the plants,
			// which asks for last frame's position to be set here.
			material.positionNode = stillNode();
			return material;
		};
		const tip = new Quaternion();
		const scatter = (
			set: typeof assets.log,
			tone: number,
			count: number,
			bounds: number,
			place: (x: number, z: number, s: number) => boolean
		) => {
			const material = woodMaterial(set, tone);
			const woodMeshes = set.geometries.map(
				(geometry) =>
					new InstancedMesh(geometry, material, Math.ceil(count / set.geometries.length))
			);
			const fill = woodMeshes.map(() => 0);
			let placed = 0;
			let tries = 0;
			while (placed < count && tries < count * 4000) {
				tries++;
				const x = -340 + woodRand() * 700;
				const z = 55 - woodRand() * 480;
				// Clear of the opening view and of the mooring.
				if (Math.hypot(x - 0.45, z - 11.8) < 22) continue;
				const s = shoreDistance(x, z);
				if (!place(x, z, s)) continue;
				const shape = placed % woodMeshes.length;
				matrix.compose(position, quaternion, scale);
				woodMeshes[shape].setMatrixAt(fill[shape], matrix);
				const shade = 0.78 + woodRand() * 0.36;
				tint.setRGB(shade, shade * 0.98, shade * 0.94);
				woodMeshes[shape].setColorAt(fill[shape], tint);
				fill[shape]++;
				placed++;
			}
			woodMeshes.forEach((mesh, i) => {
				mesh.name = "fallen-wood";
				mesh.userData.within = 240;
				mesh.count = fill[i];
				mesh.receiveShadow = true;
				computeInstancedBounds(mesh, bounds);
				meshes.push(mesh);
			});
		};
		// Trunks: fallen out from the bank, crown end in the water.
		scatter(assets.log, 1.5, counts.fallenTrunks, 2.6, (x, z, s) => {
			if (s < -1.6 || s > 1.2 || thicket(x, z) > DENSE + 0.08) return false;
			if (vnoise(x * 0.05, z * 0.05, 617) < 0.42) return false;
			const out = waterward(x, z);
			const size = 0.8 + woodRand() * 0.75;
			position.set(x, Math.max(terrainHeight(x, z), -0.25) + 0.16 * size, z);
			quaternion.setFromAxisAngle(up, Math.atan2(-out.z, out.x) + (woodRand() - 0.5) * 1.3);
			tip.setFromAxisAngle(new Vector3(0, 0, 1), -0.05 - woodRand() * 0.1);
			quaternion.multiply(tip);
			tip.setFromAxisAngle(new Vector3(1, 0, 0), woodRand() * Math.PI * 2);
			quaternion.multiply(tip);
			scale.setScalar(size);
			return true;
		});
		// Stumps: on the bank, a little way back, settled into the ground.
		scatter(assets.stump, 1.35, counts.stumps, 1.2, (x, z, s) => {
			if (s < 0.4 || s > 7 || slopeAt(x, z) > 0.6) return false;
			if (vnoise(x * 0.07, z * 0.07, 733) < 0.5) return false;
			const size = 0.55 + woodRand() * 0.7;
			position.set(x, terrainHeight(x, z) + 0.1 * size, z);
			quaternion.setFromAxisAngle(up, woodRand() * Math.PI * 2);
			scale.set(size, size * (0.9 + woodRand() * 0.5), size);
			return true;
		});
		// Driftwood: bleached limbs stranded where the waves leave them.
		scatter(assets.driftwood, 2.1, counts.driftwood, 1, (x, z, s) => {
			if (s < -0.7 || s > 1.8 || thicket(x, z) > DENSE) return false;
			if (vnoise(x * 0.09, z * 0.09, 859) < 0.5) return false;
			const size = 1.4 + woodRand() ** 1.6 * 2.6;
			position.set(x, Math.max(terrainHeight(x, z), -0.06) + 0.07 * size, z);
			quaternion.setFromAxisAngle(up, woodRand() * Math.PI * 2);
			tip.setFromAxisAngle(new Vector3(1, 0, 0), (woodRand() - 0.5) * 0.3);
			quaternion.multiply(tip);
			scale.setScalar(size);
			return true;
		});
	}

	// ── The lake bed ────────────────────────────────────────
	// Boulders and waterlogged trunks lying on the bottom wherever it is
	// shallow enough to be seen from a boat or a dive: round the shores,
	// up the bay and over the shoals. Nothing stands within reach of the
	// keel. Their own random stream, so adding them moves nothing else.
	const bedRand = mulberry32(9127);
	const bedSpot = () => {
		const x = -210 + bedRand() * 440;
		const z = 5 - bedRand() * 370;
		return { x, z, bed: shoreDistance(x, z) < -3.5 ? terrainHeight(x, z) : 0 };
	};
	{
		const bedRocks = rockShapes.map(
			(geometry) =>
				new InstancedMesh(geometry, rockMaterial, Math.ceil(counts.bedRocks / rockShapes.length))
		);
		const fill = bedRocks.map(() => 0);
		let placed = 0;
		let tries = 0;
		while (placed < counts.bedRocks && tries < counts.bedRocks * 400) {
			tries++;
			const { x, z, bed } = bedSpot();
			if (bed > -1.7 || bed < -9) continue;
			if (vnoise(x * 0.06, z * 0.06, 87) < 0.5) continue;
			const shape = placed % rockShapes.length;
			// No taller than leaves a good metre of water over it.
			const size = Math.min(0.35 + bedRand() ** 1.8 * 1.5, (-bed - 1.25) / 0.85);
			position.set(x, bed - size * 0.15, z);
			quaternion.setFromAxisAngle(up, bedRand() * Math.PI * 2);
			scale.set(
				size * (0.9 + bedRand() * 0.5),
				size * (0.7 + bedRand() * 0.3),
				size * (0.9 + bedRand() * 0.5)
			);
			matrix.compose(position, quaternion, scale);
			bedRocks[shape].setMatrixAt(fill[shape], matrix);
			const shade = 0.75 + bedRand() * 0.35;
			tint.setRGB(shade, shade, shade * 0.97);
			bedRocks[shape].setColorAt(fill[shape], tint);
			fill[shape]++;
			placed++;
		}
		bedRocks.forEach((mesh, i) => {
			mesh.count = fill[i];
			mesh.receiveShadow = true;
			mesh.userData.mainViewOnly = true;
			computeInstancedBounds(mesh, 1.4);
			meshes.push(mesh);
		});

		const bedLogs = new InstancedMesh(createLogGeometry(), snagMaterial, counts.bedLogs);
		let logs = 0;
		tries = 0;
		while (logs < counts.bedLogs && tries < counts.bedLogs * 600) {
			tries++;
			const { x, z, bed } = bedSpot();
			if (bed > -1.9 || bed < -8) continue;
			const length = 3 + bedRand() * 4.5;
			const girth = length * (0.5 + bedRand() * 0.35);
			position.set(x, bed + girth * 0.035, z);
			quaternion.setFromAxisAngle(up, bedRand() * Math.PI * 2);
			snagTilt.setFromAxisAngle(snagAxis.set(0, 0, 1), (bedRand() - 0.5) * 0.14);
			quaternion.multiply(snagTilt);
			scale.set(length, girth, girth);
			matrix.compose(position, quaternion, scale);
			bedLogs.setMatrixAt(logs, matrix);
			const shade = 0.7 + bedRand() * 0.4;
			tint.setRGB(shade, shade * 0.97, shade * 0.9);
			bedLogs.setColorAt(logs, tint);
			logs++;
		}
		bedLogs.count = logs;
		bedLogs.receiveShadow = true;
		bedLogs.userData.mainViewOnly = true;
		computeInstancedBounds(bedLogs, 0.7);
		meshes.push(bedLogs);
	}

	// ── Ferns on the banks near the camera ──────────────────
	const fernMaterial = new TranslucentStandardMaterial();
	fernMaterial.translucency = float(0.9);
	fernMaterial.roughness = 0.8;
	fernMaterial.side = DoubleSide;
	// The fern texture carries its own cut-out.
	fernMaterial.alphaTest = 0.4;
	fernMaterial.alphaToCoverage = true;
	const fernSample = texture(assets.ferns.map, uv());
	fernMaterial.colorNode = vec4(fernSample.rgb.mul(1.05), fernSample.a.mul(clearOfCamera));
	fernMaterial.positionNode = swayNode(time, noiseTexture, 0.055, 0, boat);

	const fernShapes = assets.ferns.geometries;
	for (const local of [true, false]) {
		const share = Math.round(counts.ferns * (local ? 0.5 : 0.5));
		const fernMeshes = fernShapes.map(
			(geometry) => new InstancedMesh(geometry, fernMaterial, Math.ceil(share / fernShapes.length))
		);
		const fernFill = fernMeshes.map(() => 0);
		let fernCount = 0;
		let fernTries = 0;
		while (fernCount < share && fernTries < share * (local ? 80 : 400)) {
			fernTries++;
			const x = local ? FOCUS.x + (rand() - 0.5) * 110 : -340 + rand() * 700;
			const z = local ? FOCUS.z + 40 - rand() * 110 : 55 - rand() * 480;
			if (!local && Math.abs(x - FOCUS.x) < 55 && z < FOCUS.z + 40 && z > FOCUS.z - 70) continue;
			const s = shoreDistance(x, z);
			// Far away only the fringe at the water's edge is ever seen.
			if (s < 0.3 || s > (local ? 26 : 5)) continue;
			// Thickest right at the edge, where they lean out over the water.
			if (local && s > 4 && rand() < 0.35) continue;
			if (vnoise(x * 0.16, z * 0.16, 95) < (local ? 0.36 : 0.3)) continue;
			const shape = fernCount % fernShapes.length;
			const size = (1 + rand() * 1.3) * (s < 2 ? 1.15 : 1);
			position.set(x, terrainHeight(x, z), z);
			quaternion.setFromAxisAngle(up, rand() * Math.PI * 2);
			scale.set(size, size * (0.9 + rand() * 0.4), size);
			matrix.compose(position, quaternion, scale);
			fernMeshes[shape].setMatrixAt(fernFill[shape], matrix);
			const shade = 0.75 + rand() * 0.45;
			tint.setRGB(shade * (0.9 + rand() * 0.2), shade, shade * 0.9);
			fernMeshes[shape].setColorAt(fernFill[shape], tint);
			fernFill[shape]++;
			fernCount++;
		}
		fernMeshes.forEach((mesh, i) => {
			mesh.count = fernFill[i];
			mesh.receiveShadow = local;
			computeInstancedBounds(mesh, 1.3);
			meshes.push(mesh);
		});
	}

	// ── Reeds, bank grass and submerged weed ────────────────
	const reedMaterial = new TranslucentStandardMaterial();
	reedMaterial.roughness = 0.8;
	reedMaterial.side = DoubleSide;
	const reedHeight = attribute("foliage", "float");
	const blade = mix(vec3(0.03, 0.075, 0.022), vec3(0.15, 0.24, 0.065), reedHeight);
	const drowned = tslSmoothstep(0.0, -0.5, positionWorld.y);
	reedMaterial.colorNode = mix(blade, vec3(0.06, 0.12, 0.04), drowned.mul(0.8));
	// Thin blades glow against the sun; drowned weed does not.
	reedMaterial.translucency = float(1.1).mul(float(1).sub(drowned));
	reedMaterial.positionNode = swayNode(time, noiseTexture, 0.11, 0, boat);

	const reedGeometry = createReedGeometry();
	for (const local of [true, false]) {
		const share = Math.round(counts.reeds * (local ? 0.6 : 0.4));
		const reeds = new InstancedMesh(reedGeometry, reedMaterial, share);
		let reedCount = 0;
		let reedTries = 0;
		while (reedCount < share && reedTries < share * (local ? 60 : 300)) {
			reedTries++;
			const x = local ? FOCUS.x + (rand() - 0.5) * 150 : -340 + rand() * 700;
			const z = local ? FOCUS.z + 34 - rand() * 150 : 55 - rand() * 480;
			if (!local && Math.abs(x - FOCUS.x) < 75 && z < FOCUS.z + 34 && z > FOCUS.z - 116) continue;
			const s = shoreDistance(x, z);
			// Far banks: only the fringe either side of the waterline.
			if (local ? s < -9 || s > 34 : s < -3 || s > 3) continue;
			const patch = vnoise(x * 0.13, z * 0.13, 91);
			// Dense stands at the waterline, scattered weed further out, and
			// rough grass over the banks behind.
			if (s < -2.5 ? patch < 0.62 : s < 5 ? patch < 0.34 : patch < 0.24) continue;
			const y = terrainHeight(x, z);
			const tall = s < -2.5 ? 0.35 + rand() * 0.5 : 0.6 + rand() * 0.95;
			position.set(x, y - 0.03, z);
			quaternion.setFromAxisAngle(up, rand() * Math.PI * 2);
			const spread = 1 + rand() * 1.6;
			scale.set(spread, tall, spread);
			matrix.compose(position, quaternion, scale);
			reeds.setMatrixAt(reedCount, matrix);
			const shade = 0.75 + rand() * 0.5;
			tint.setRGB(shade * (0.9 + rand() * 0.25), shade, shade * 0.9);
			reeds.setColorAt(reedCount, tint);
			reedCount++;
		}
		reeds.count = reedCount;
		reeds.receiveShadow = local;
		computeInstancedBounds(reeds, 1.4);
		meshes.push(reeds);
	}

	// ── Weed beds ───────────────────────────────────────────
	// Long weed growing up from the bed in drifts, in water from a
	// couple of metres to six or so deep. It stops a good metre short of
	// the surface, so the hull passes over it, and it sways with the rest.
	{
		const weed = new InstancedMesh(reedGeometry, reedMaterial, counts.deepWeed);
		let placed = 0;
		let tries = 0;
		while (placed < counts.deepWeed && tries < counts.deepWeed * 120) {
			tries++;
			const { x, z, bed } = bedSpot();
			if (bed > -1.6 || bed < -6.5) continue;
			// Drifts, with open sand between: a lake bed, not a lawn.
			if (vnoise(x * 0.055, z * 0.055, 331) < 0.6) continue;
			const tall = Math.min(0.7 + bedRand() * 2.3, -bed - 1.15);
			if (tall < 0.45) continue;
			position.set(x, bed - 0.04, z);
			quaternion.setFromAxisAngle(up, bedRand() * Math.PI * 2);
			const spread = 1.6 + bedRand() * 2;
			scale.set(spread, tall, spread);
			matrix.compose(position, quaternion, scale);
			weed.setMatrixAt(placed, matrix);
			const shade = 0.7 + bedRand() * 0.5;
			tint.setRGB(shade * (0.85 + bedRand() * 0.25), shade, shade * 0.85);
			weed.setColorAt(placed, tint);
			placed++;
		}
		weed.count = placed;
		weed.userData.mainViewOnly = true;
		computeInstancedBounds(weed, 1.4);
		meshes.push(weed);
	}

	// ── Bulrushes ───────────────────────────────────────────
	// Small stands here and there right at the waterline, a few clumps
	// each, standing in the shallows and up onto the wet edge of the bank,
	// to soften the line where the shore meets the water. Their own
	// random stream, so adding them moves nothing else.
	const rushRand = mulberry32(4417);
	// Lambert: no specular sheen, which turned the blades white against the sun.
	const rushMaterial = new TranslucentLambertMaterial();
	rushMaterial.side = DoubleSide;
	const rushUp = attribute("foliage", "float");
	const rushHead = attribute("head", "float");
	const rushGreen = mix(vec3(0.05, 0.09, 0.03), vec3(0.27, 0.34, 0.12), rushUp.min(1));
	// Seed heads: velvety brown, darker toward the bottom of each head.
	rushMaterial.colorNode = mix(rushGreen, vec3(0.2, 0.11, 0.05), rushHead);
	// The leaves let light through; the dense seed heads do not.
	rushMaterial.translucency = float(1).sub(rushHead).mul(0.9);
	rushMaterial.positionNode = swayNode(time, noiseTexture, 0.07, 0, boat);
	const rushGeometry = createBulrushGeometry();
	for (const local of [true, false]) {
		const share = Math.round(counts.bulrushes * (local ? 0.55 : 0.45));
		const rushes = new InstancedMesh(rushGeometry, rushMaterial, share);
		let rushCount = 0;
		let tries = 0;
		while (rushCount < share && tries < share * 200) {
			tries++;
			const cx = local ? FOCUS.x + (rushRand() - 0.5) * 150 : -340 + rushRand() * 700;
			const cz = local ? FOCUS.z + 34 - rushRand() * 150 : 55 - rushRand() * 480;
			if (!local && Math.abs(cx - FOCUS.x) < 75 && cz < FOCUS.z + 34 && cz > FOCUS.z - 116)
				continue;
			const cs = shoreDistance(cx, cz);
			if (cs < -2 || cs > 0.6) continue;
			// Stands only where a patchy mask allows, so they come in groups
			// with open shore between.
			if (vnoise(cx * 0.045, cz * 0.045, 173) < 0.5) continue;
			if (slopeAt(cx, cz) > 0.7) continue;
			const clumps = 4 + Math.floor(rushRand() * 8);
			const radius = 1 + rushRand() * 1.8;
			for (let c = 0; c < clumps && rushCount < share; c++) {
				const a = rushRand() * Math.PI * 2;
				const d = Math.sqrt(rushRand()) * radius;
				const x = cx + Math.cos(a) * d;
				const z = cz + Math.sin(a) * d;
				const s = shoreDistance(x, z);
				if (s < -2.2 || s > 1) continue;
				const y = terrainHeight(x, z);
				// Taller in the middle of a stand, and shorter up the bank.
				const middle = 1 - d / (radius + 0.01);
				const tall = (1.6 + middle * 0.7 + rushRand() * 0.5) * (s > 0 ? 0.85 : 1);
				position.set(x, y - 0.04, z);
				quaternion.setFromAxisAngle(up, rushRand() * Math.PI * 2);
				const spread = 1.2 + rushRand() * 0.9;
				scale.set(spread, tall, spread);
				matrix.compose(position, quaternion, scale);
				rushes.setMatrixAt(rushCount, matrix);
				const shade = 0.8 + rushRand() * 0.35;
				tint.setRGB(shade * (0.92 + rushRand() * 0.18), shade, shade * 0.88);
				rushes.setColorAt(rushCount, tint);
				rushCount++;
			}
		}
		rushes.count = rushCount;
		rushes.receiveShadow = local;
		rushes.castShadow = local;
		computeInstancedBounds(rushes, 1.4);
		meshes.push(rushes);
	}

	const culler = createInstanceCuller(atmosphere.sunDirection);
	for (const mesh of meshes) {
		mesh.instanceMatrix.needsUpdate = true;
		if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
		// Everything that sways is culled per instance on the GPU. Trees
		// cast shadows a long way at this sun; plants hardly at all.
		const material = mesh.material as MeshLambertNodeMaterial;
		if (swaying.has(material.positionNode as object)) {
			const tall = mesh.geometry.boundingSphere ? mesh.geometry.boundingSphere.radius > 2 : true;
			culler.add(mesh, tall ? 60 : 8, mesh.userData.within as number | undefined);
		}
		scene.add(mesh);
	}

	return {
		cull: (renderer, camera) => culler.update(renderer, camera),
		setBoat: (x, z, heading) => {
			boat.value.set(x, z, -Math.sin(heading), -Math.cos(heading));
		},
		dispose: () => {
			// Shared materials and the loaded model geometry are each
			// disposed once; dispose() is safe to call twice on either.
			for (const atlas of atlases) atlas.dispose();
			culler.dispose();
			for (const mesh of meshes) {
				scene.remove(mesh);
				mesh.geometry.dispose();
				(mesh.material as MeshStandardNodeMaterial | MeshLambertNodeMaterial).dispose();
				mesh.dispose();
			}
		},
	};
};
