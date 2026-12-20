import type { BufferGeometry } from "three/webgpu";
import { Quaternion, Vector3 } from "three/webgpu";
import { mulberry32 } from "./noise";
import { TreeBuilder } from "./tree-builder";

/*
 * The shrubs and herbs that line the banks.
 *
 * Each is built in metres, standing on the origin, from woody stems and
 * flat cards that each carry a picture of one whole scanned twig (the
 * sheet baked by scripts/lake/bake-sprigs.py). A twig card is always
 * drawn at about the size the twig really is, so a bigger shrub has more
 * twigs, not bigger leaves; instances are planted at close to scale 1.
 *
 * Four habits, several plants of each, so that no outline repeats along a
 * bank: upright thickets of many stems (willow, alder), low mounds, loose
 * red-stemmed sprawlers, and saplings with a single trunk.
 */

/** One square of the twig sheet: [u, v of its bottom-left corner, size]. */
type Cell = [number, number, number];
const GRID = 4;
const cell = (col: number, row: number): Cell => [col / GRID, 1 - (row + 1) / GRID, 1 / GRID];

/** Leafy twigs with small oval leaves on red stems. */
const TWIGS = [cell(0, 0), cell(1, 0), cell(2, 0)];
/**
 * Whole thin, narrow-leaved plants, with the width in metres that each
 * one's square shows at the size it was scanned.
 */
const BRUSH: { cell: Cell; side: number }[] = [
	{ cell: cell(3, 0), side: 1.77 },
	{ cell: cell(0, 1), side: 1.58 },
	{ cell: cell(1, 1), side: 2.2 },
	{ cell: cell(2, 1), side: 1.36 },
];
/** Single herb stems, by kind, with the height each grows to. */
const HERBS = {
	nettle: { cells: [cell(3, 1), cell(0, 2), cell(1, 2)], tall: [0.75, 1.25] },
	flower: { cells: [cell(2, 2), cell(2, 2), cell(0, 3)], tall: [0.6, 1.0] },
	leafy: { cells: [cell(3, 2), cell(0, 3)], tall: [0.45, 0.8] },
	spike: { cells: [cell(1, 3), cell(2, 3)], tall: [0.6, 0.95] },
	pink: { cells: [cell(3, 3)], tall: [0.5, 0.8] },
} as const;

const UP = new Vector3(0, 1, 0);
type Rand = () => number;
const pick = <T>(rand: Rand, list: readonly T[]) => list[Math.floor(rand() * list.length)];

/**
 * Hang one twig card by its root, growing along `along`, turned `roll`
 * about that line. `heart` is the middle of the plant: cards are shaded as
 * though they were part of one rounded mass about it, which keeps a shrub
 * from breaking up into separately lit squares.
 */
const hang = (
	tree: TreeBuilder,
	sheet: Cell,
	root: Vector3,
	along: Vector3,
	size: number,
	roll: number,
	heart: Vector3,
	shade: number
) => {
	const side = new Vector3().crossVectors(
		along,
		Math.abs(along.y) > 0.92 ? new Vector3(1, 0, 0) : UP
	);
	side.normalize().applyAxisAngle(along, roll);
	const half = side.multiplyScalar(size / 2);
	const tip = root.clone().addScaledVector(along, size);
	const middle = root.clone().lerp(tip, 0.5);
	const normal = middle.sub(heart).normalize();
	normal.y += 0.35;
	tree.card(
		[root.clone().sub(half), root.clone().add(half), tip.clone().sub(half), tip.clone().add(half)],
		normal.normalize(),
		shade,
		sheet
	);
};

const outward = (angle: number, rise: number) =>
	new Vector3(Math.cos(angle), rise, Math.sin(angle)).normalize();

interface Upright {
	stems: number;
	tall: number;
	/** How far the stems fan out from upright, radians. */
	splay: number;
	/** Twig cards on each stem, and their size in metres. */
	twigs: number;
	twig: number;
}

/** A thicket of stems from one stool, leafy for the top two thirds. */
const upright = (seed: number, shape: Upright) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const heart = new Vector3(0, shape.tall * 0.5, 0);
	const turn = rand() * Math.PI * 2;
	for (let i = 0; i < shape.stems; i++) {
		const angle = turn + (i / shape.stems) * Math.PI * 2 + (rand() - 0.5) * 0.9;
		// One or two stand nearly straight; the rest lean out.
		const lean = shape.splay * (i === 0 ? 0.15 : 0.45 + rand() * 0.75);
		const length = shape.tall * (0.68 + rand() * 0.36);
		const heading = outward(angle, 0)
			.multiplyScalar(Math.sin(lean))
			.add(new Vector3(0, Math.cos(lean), 0));
		let at = outward(angle, 0).multiplyScalar(0.04 + rand() * 0.1);
		let radius = 0.016 + rand() * 0.012;
		const pieces = 3;
		const points: Vector3[] = [at.clone()];
		for (let p = 0; p < pieces; p++) {
			// Stems lean out at the foot and straighten toward the light.
			heading.lerp(UP, 0.16).normalize();
			heading.x += (rand() - 0.5) * 0.16;
			heading.z += (rand() - 0.5) * 0.16;
			heading.normalize();
			const next = at.clone().addScaledVector(heading, length / pieces);
			tree.tube(at, next, radius, radius * 0.62, 3);
			radius *= 0.62;
			at = next;
			points.push(at.clone());
		}
		for (let t = 0; t < shape.twigs; t++) {
			// Bare for the bottom quarter, where the stems show.
			const along = 0.26 + (t / (shape.twigs - 1)) * 0.74;
			const scaled = along * pieces;
			const index = Math.min(pieces - 1, Math.floor(scaled));
			const root = points[index].clone().lerp(points[index + 1], scaled - index);
			const last = t === shape.twigs - 1;
			const out = outward(
				angle + (t % 2 ? 1.25 : -1.25) + (rand() - 0.5) * 1.2,
				0.2 + rand() * 0.7
			);
			const grow = last ? heading.clone() : out.lerp(heading, 0.25 + rand() * 0.2).normalize();
			hang(
				tree,
				pick(rand, TWIGS),
				root,
				grow,
				shape.twig * (0.78 + rand() * 0.44) * (1 - along * 0.18),
				(rand() - 0.5) * 2.4,
				heart,
				0.42 + along * 0.58
			);
		}
	}
	return tree.build();
};

/** A low rounded bush: twigs growing out of a hidden frame of short stems. */
const mound = (seed: number, wide: number, tall: number, twigs: number, twig: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const heart = new Vector3(0, tall * 0.3, 0);
	for (let i = 0; i < 5; i++) {
		const out = outward(rand() * Math.PI * 2, 0.5 + rand() * 1.2);
		tree.tube(new Vector3(0, 0, 0), out.multiplyScalar(tall * 0.55), 0.02, 0.008, 3);
	}
	for (let i = 0; i < twigs; i++) {
		const angle = rand() * Math.PI * 2;
		// More on top and on the shoulders than round the skirt.
		const rise = rand() ** 0.7;
		const dir = outward(angle, rise * 1.9);
		const reach = 0.3 + rand() * 0.42;
		const root = new Vector3(
			dir.x * wide * 0.5 * reach,
			dir.y * tall * reach * 0.8,
			dir.z * wide * 0.5 * reach
		);
		dir.y += 0.25;
		hang(
			tree,
			pick(rand, TWIGS),
			root,
			dir.normalize(),
			twig * (0.75 + rand() * 0.5),
			(rand() - 0.5) * 2.6,
			heart,
			0.4 + rise * 0.6
		);
	}
	return tree.build();
};

/** A loose, twiggy plant of long thin shoots: more air than leaf. */
const sprawler = (seed: number, shoots: number, grown: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const heart = new Vector3(0, 0.5, 0);
	const turn = rand() * Math.PI * 2;
	for (let i = 0; i < shoots; i++) {
		const angle = turn + (i / shoots) * Math.PI * 2 + (rand() - 0.5) * 0.8;
		const plant = pick(rand, BRUSH);
		const lean = i === 0 ? 0.1 : 0.25 + rand() * 0.6;
		const along = outward(angle, 0)
			.multiplyScalar(Math.sin(lean))
			.add(new Vector3(0, Math.cos(lean), 0));
		const root = outward(angle, 0).multiplyScalar(rand() * 0.25);
		root.y = -0.04;
		const size = plant.side * grown * (0.85 + rand() * 0.35);
		const roll = rand() * Math.PI;
		// Two cards crossed, so the shoot has some body from every side.
		hang(tree, plant.cell, root, along, size, roll, heart, 0.75 + rand() * 0.25);
		hang(tree, plant.cell, root, along, size, roll + Math.PI / 2, heart, 0.6 + rand() * 0.25);
	}
	return tree.build();
};

/** A young tree: one thin trunk, side branches, and a narrow crown. */
const sapling = (seed: number, tall: number, twig: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const heart = new Vector3(0, tall * 0.6, 0);
	const pieces = 4;
	const heading = new Vector3((rand() - 0.5) * 0.25, 1, (rand() - 0.5) * 0.25).normalize();
	let at = new Vector3(0, -0.05, 0);
	let radius = 0.034 + rand() * 0.012;
	const points: Vector3[] = [at.clone()];
	for (let p = 0; p < pieces; p++) {
		heading.x += (rand() - 0.5) * 0.14;
		heading.z += (rand() - 0.5) * 0.14;
		heading.lerp(UP, 0.3).normalize();
		const next = at.clone().addScaledVector(heading, tall / pieces);
		tree.tube(at, next, radius, radius * 0.66, 4);
		radius *= 0.66;
		at = next;
		points.push(at.clone());
	}
	const boughs = 9 + Math.floor(rand() * 4);
	let angle = rand() * Math.PI * 2;
	for (let b = 0; b < boughs; b++) {
		// Clear of branches for the bottom third; the crown narrows upward.
		const along = 0.32 + (b / (boughs - 1)) * 0.66;
		const scaled = along * pieces;
		const index = Math.min(pieces - 1, Math.floor(scaled));
		const root = points[index].clone().lerp(points[index + 1], scaled - index);
		angle += 2.4 + (rand() - 0.5) * 0.6;
		const out = outward(angle, 0.45 + along * 0.9);
		const reach = tall * (0.3 - along * 0.2) * (0.7 + rand() * 0.6);
		const tip = root.clone().addScaledVector(out, reach);
		tree.tube(root, tip, 0.011, 0.004, 3);
		const count = reach > 0.5 ? 3 : 2;
		for (let t = 0; t < count; t++) {
			const from = root.clone().lerp(tip, 0.35 + (t / (count - 1)) * 0.65);
			const grow = out
				.clone()
				.add(
					outward(angle + (t % 2 ? 1 : -1) * (0.6 + rand() * 0.6), rand() * 0.6).multiplyScalar(0.7)
				)
				.normalize();
			hang(
				tree,
				pick(rand, TWIGS),
				from,
				t === count - 1 ? out : grow,
				twig * (0.8 + rand() * 0.4),
				(rand() - 0.5) * 2.4,
				heart,
				0.45 + along * 0.55
			);
		}
	}
	hang(tree, pick(rand, TWIGS), at, heading, twig, rand() * 3, heart, 1);
	return tree.build();
};

export type ShrubHabit = "upright" | "mound" | "sprawler" | "sapling";

export interface ShrubShape {
	habit: ShrubHabit;
	geometry: BufferGeometry;
	/** Half its width in metres, for spacing plants. */
	reach: number;
}

/** Every shrub the banks are planted with. */
export const createShrubGeometries = (): ShrubShape[] => [
	{
		habit: "upright",
		reach: 1.0,
		geometry: upright(701, { stems: 6, tall: 2.3, splay: 0.5, twigs: 6, twig: 0.66 }),
	},
	{
		habit: "upright",
		reach: 0.8,
		geometry: upright(702, { stems: 5, tall: 1.7, splay: 0.42, twigs: 5, twig: 0.6 }),
	},
	{
		habit: "upright",
		reach: 1.3,
		geometry: upright(703, { stems: 8, tall: 2.7, splay: 0.62, twigs: 6, twig: 0.7 }),
	},
	{
		habit: "upright",
		reach: 0.7,
		geometry: upright(704, { stems: 4, tall: 1.3, splay: 0.6, twigs: 5, twig: 0.5 }),
	},
	{ habit: "mound", reach: 1.0, geometry: mound(711, 1.9, 1.0, 36, 0.6) },
	{ habit: "mound", reach: 0.7, geometry: mound(712, 1.3, 0.75, 24, 0.54) },
	{ habit: "mound", reach: 1.3, geometry: mound(713, 2.5, 1.3, 50, 0.64) },
	{ habit: "sprawler", reach: 1.0, geometry: sprawler(721, 4, 1) },
	{ habit: "sprawler", reach: 0.8, geometry: sprawler(722, 3, 0.8) },
	{ habit: "sprawler", reach: 1.3, geometry: sprawler(723, 5, 1.15) },
	{ habit: "sapling", reach: 0.9, geometry: sapling(731, 3.4, 0.66) },
	{ habit: "sapling", reach: 1.1, geometry: sapling(732, 4.4, 0.72) },
	{ habit: "sapling", reach: 0.7, geometry: sapling(733, 2.6, 0.6) },
];

/** A patch of herbs: a handful of stems, each one card. */
const patch = (seed: number, kinds: (keyof typeof HERBS)[], stems: number, radius: number) => {
	const rand = mulberry32(seed);
	const tree = new TreeBuilder();
	const heart = new Vector3(0, 0.3, 0);
	const lean = new Quaternion();
	for (let i = 0; i < stems; i++) {
		const herb = HERBS[pick(rand, kinds)];
		const angle = rand() * Math.PI * 2;
		const root = outward(angle, 0).multiplyScalar(Math.sqrt(rand()) * radius);
		root.y = -0.03;
		lean.setFromAxisAngle(outward(angle + Math.PI / 2, 0), 0.05 + rand() * 0.3);
		const along = UP.clone().applyQuaternion(lean);
		const size = herb.tall[0] + rand() * (herb.tall[1] - herb.tall[0]);
		const sheet = pick(rand, herb.cells);
		// One card a stem, each turned its own way: a patch has enough of
		// them that it holds up from any side.
		hang(tree, sheet, root, along, size, rand() * Math.PI, heart, 0.7 + rand() * 0.3);
	}
	return tree.build();
};

/** The herb patches that grow along the open stretches of bank. */
export const createHerbGeometries = (): BufferGeometry[] => [
	patch(801, ["nettle"], 9, 0.55),
	patch(802, ["nettle", "leafy"], 7, 0.4),
	patch(803, ["flower", "leafy"], 8, 0.5),
	patch(804, ["spike"], 8, 0.45),
	patch(805, ["spike", "flower"], 7, 0.5),
	patch(806, ["pink", "leafy"], 7, 0.4),
];
