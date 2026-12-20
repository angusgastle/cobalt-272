#!/usr/bin/env node
/**
 * Bake hero tree GLBs offline for fast zero-loop browser loading and lower GPU load.
 *
 *   node scripts/lake/optimize-baked-trees.mjs
 *
 * Reads public/lake/models/tree-*.glb, applies:
 *   1. Island thinning on over-dense leaf/twig primitives (and simplify on trunk/branches)
 *      to bring each hero tree from ~80k-101k tris down to ~22k-26k tris while scaling
 *      surviving leaf sprays slightly so canopy volume stays closed.
 *   2. Node world transform baking, trunk-foot centering on (0,0,0), and unit-height scaling.
 *   3. Crown exposure (`_FOLIAGE` scalar vertex attribute: 0 on wood, 0.3..1.0 on foliage)
 *      and rounded-crown foliage normal blending (eliminating loadTreeModel() main-thread loops).
 *   4. Single merged primitive + meshopt compression for 1-draw-call / zero-repack loading.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// Resolve @gltf-transform + meshoptimizer from local node_modules or npx cache.
const findModuleRoot = () => {
	const local = path.resolve("node_modules");
	if (fs.existsSync(path.join(local, "@gltf-transform/core"))) return local;
	const npxDir = path.join(os.homedir(), ".npm/_npx");
	if (fs.existsSync(npxDir)) {
		for (const entry of fs.readdirSync(npxDir)) {
			const candidate = path.join(npxDir, entry, "node_modules");
			if (
				fs.existsSync(path.join(candidate, "@gltf-transform/core")) &&
				fs.existsSync(path.join(candidate, "meshoptimizer"))
			) {
				return candidate;
			}
		}
	}
	throw new Error("Could not locate @gltf-transform/core and meshoptimizer");
};

const modRoot = findModuleRoot();
const req = createRequire(path.join(modRoot, "noop.js"));
const { Document, NodeIO } = req("@gltf-transform/core");
const { ALL_EXTENSIONS, EXTMeshoptCompression } = req("@gltf-transform/extensions");
const { quantize, reorder } = req("@gltf-transform/functions");
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = req("meshoptimizer");

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
	"meshopt.decoder": MeshoptDecoder,
	"meshopt.encoder": MeshoptEncoder,
});

const mulberry32 = (seed) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

/**
 * Thin disconnected leaf/twig islands deterministically and scale survivors
 * by sqrt(1/keepRatio) * growBias so visual canopy density remains full.
 */
const thinIslands = (pos, norm, uv, indices, keepRatio, growBias, seed) => {
	if (keepRatio >= 0.999) {
		return { pos, norm, uv, indices };
	}
	const rand = mulberry32(seed);
	const count = pos.length / 3;
	const parent = new Uint32Array(count);
	for (let i = 0; i < count; i++) parent[i] = i;
	const find = (i) => {
		while (parent[i] !== i) {
			parent[i] = parent[parent[i]];
			i = parent[i];
		}
		return i;
	};
	for (let i = 0; i < indices.length; i += 3) {
		const a = find(indices[i]);
		const b = find(indices[i + 1]);
		const c = find(indices[i + 2]);
		parent[b] = a;
		parent[c] = a;
	}

	const islands = new Map();
	for (let i = 0; i < count; i++) {
		const root = find(i);
		let entry = islands.get(root);
		if (!entry) {
			entry = { x: 0, y: 0, z: 0, n: 0, keep: rand() < keepRatio };
			islands.set(root, entry);
		}
		entry.x += pos[i * 3];
		entry.y += pos[i * 3 + 1];
		entry.z += pos[i * 3 + 2];
		entry.n++;
	}

	const grow = Math.sqrt(1 / keepRatio) * growBias;
	const remap = new Int32Array(count).fill(-1);
	const outPos = [];
	const outNorm = [];
	const outUv = [];
	for (let i = 0; i < count; i++) {
		const entry = islands.get(find(i));
		if (!entry.keep) continue;
		remap[i] = outPos.length / 3;
		const cx = entry.x / entry.n;
		const cy = entry.y / entry.n;
		const cz = entry.z / entry.n;
		outPos.push(
			cx + (pos[i * 3] - cx) * grow,
			cy + (pos[i * 3 + 1] - cy) * grow,
			cz + (pos[i * 3 + 2] - cz) * grow
		);
		outNorm.push(norm[i * 3], norm[i * 3 + 1], norm[i * 3 + 2]);
		outUv.push(uv[i * 2], uv[i * 2 + 1]);
	}

	const outIdx = [];
	for (let i = 0; i < indices.length; i += 3) {
		const a = remap[indices[i]];
		if (a < 0) continue;
		outIdx.push(a, remap[indices[i + 1]], remap[indices[i + 2]]);
	}
	return {
		pos: new Float32Array(outPos),
		norm: new Float32Array(outNorm),
		uv: new Float32Array(outUv),
		indices: new Uint32Array(outIdx),
	};
};

/** Simplify wood geometry directly via MeshoptSimplifier while locking borders. */
const simplifyPart = (pos, norm, uv, indices, targetRatio, targetError = 0.03) => {
	if (targetRatio >= 0.999 || indices.length < 120) {
		return { pos, norm, uv, indices };
	}
	const targetCount = Math.max(36, Math.floor((indices.length / 3) * targetRatio) * 3);
	const [simplified] = MeshoptSimplifier.simplify(indices, pos, 3, targetCount, targetError, [
		"LockBorder",
	]);
	// Compact unused vertices
	const used = new Int32Array(pos.length / 3).fill(-1);
	const outPos = [];
	const outNorm = [];
	const outUv = [];
	const outIdx = new Uint32Array(simplified.length);
	for (let i = 0; i < simplified.length; i++) {
		const old = simplified[i];
		let mapped = used[old];
		if (mapped < 0) {
			mapped = outPos.length / 3;
			used[old] = mapped;
			outPos.push(pos[old * 3], pos[old * 3 + 1], pos[old * 3 + 2]);
			outNorm.push(norm[old * 3], norm[old * 3 + 1], norm[old * 3 + 2]);
			outUv.push(uv[old * 2], uv[old * 2 + 1]);
		}
		outIdx[i] = mapped;
	}
	return {
		pos: new Float32Array(outPos),
		norm: new Float32Array(outNorm),
		uv: new Float32Array(outUv),
		indices: outIdx,
	};
};

const TREES = [
	{ file: "tree-broadleaf.glb", leafKeep: 0.28, leafGrow: 0.94, woodRatio: 0.35, seed: 101 },
	{ file: "tree-jacaranda.glb", leafKeep: 0.36, leafGrow: 0.94, woodRatio: 0.32, seed: 202 },
	{ file: "tree-fir-a.glb", leafKeep: 0.36, leafGrow: 0.95, woodRatio: 0.28, seed: 303 },
	{ file: "tree-fir-b.glb", leafKeep: 0.38, leafGrow: 0.95, woodRatio: 0.3, seed: 404 },
];

const MODELS_DIR = path.resolve("public/lake/models");

for (const spec of TREES) {
	const filePath = path.join(MODELS_DIR, spec.file);
	const beforeBytes = fs.statSync(filePath).size;
	const doc = await io.read(filePath);
	const root = doc.getRoot();
	const node = root.listNodes().find((n) => n.getMesh());
	const mesh = node.getMesh();
	const worldMatrix = node.getWorldMatrix(); // column-major 16-element array

	const transformPoint = (x, y, z) => [
		worldMatrix[0] * x + worldMatrix[4] * y + worldMatrix[8] * z + worldMatrix[12],
		worldMatrix[1] * x + worldMatrix[5] * y + worldMatrix[9] * z + worldMatrix[13],
		worldMatrix[2] * x + worldMatrix[6] * y + worldMatrix[10] * z + worldMatrix[14],
	];
	const transformDir = (x, y, z) => {
		const nx = worldMatrix[0] * x + worldMatrix[4] * y + worldMatrix[8] * z;
		const ny = worldMatrix[1] * x + worldMatrix[5] * y + worldMatrix[9] * z;
		const nz = worldMatrix[2] * x + worldMatrix[6] * y + worldMatrix[10] * z;
		const len = Math.hypot(nx, ny, nz) || 1;
		return [nx / len, ny / len, nz / len];
	};

	let beforeTris = 0;
	const parts = [];
	for (const prim of mesh.listPrimitives()) {
		// Idempotency: if already baked (single merged primitive with _FOLIAGE), skip re-thinning!
		if (prim.getAttribute("_FOLIAGE")) {
			console.log(`${spec.file}: already baked with _FOLIAGE, skipping.`);
			parts.length = 0;
			break;
		}
		const matName = prim.getMaterial()?.getName() ?? "";
		const isLeaves = matName.includes("leaves") || matName.includes("twig");
		const isTrunk = matName.includes("trunk");

		const posAcc = prim.getAttribute("POSITION");
		const normAcc = prim.getAttribute("NORMAL");
		const uvAcc = prim.getAttribute("TEXCOORD_0");
		const idxAcc = prim.getIndices();

		const count = posAcc.getCount();
		const pos = new Float32Array(count * 3);
		const norm = new Float32Array(count * 3);
		const uv = new Float32Array(count * 2);
		const tmp3 = [0, 0, 0];
		const tmp2 = [0, 0];
		for (let i = 0; i < count; i++) {
			posAcc.getElement(i, tmp3);
			const p = transformPoint(tmp3[0], tmp3[1], tmp3[2]);
			pos[i * 3] = p[0];
			pos[i * 3 + 1] = p[1];
			pos[i * 3 + 2] = p[2];

			normAcc.getElement(i, tmp3);
			const n = transformDir(tmp3[0], tmp3[1], tmp3[2]);
			norm[i * 3] = n[0];
			norm[i * 3 + 1] = n[1];
			norm[i * 3 + 2] = n[2];

			uvAcc.getElement(i, tmp2);
			uv[i * 2] = tmp2[0];
			uv[i * 2 + 1] = tmp2[1];
		}
		const indices = new Uint32Array(idxAcc.getArray());
		beforeTris += indices.length / 3;

		const processed = isLeaves
			? thinIslands(pos, norm, uv, indices, spec.leafKeep, spec.leafGrow, spec.seed)
			: simplifyPart(pos, norm, uv, indices, spec.woodRatio);

		parts.push({ ...processed, isLeaves, isTrunk });
	}

	if (parts.length === 0) continue;

	const trunk = parts.find((p) => p.isTrunk);
	let low = Infinity;
	let high = -Infinity;
	for (const part of parts) {
		for (let i = 0; i < part.pos.length; i += 3) {
			low = Math.min(low, part.pos[i + 1]);
			high = Math.max(high, part.pos[i + 1]);
		}
	}

	let footX = 0;
	let footZ = 0;
	let footCount = 0;
	for (let i = 0; i < trunk.pos.length; i += 3) {
		if (trunk.pos[i + 1] > low + (high - low) * 0.04) continue;
		footX += trunk.pos[i];
		footZ += trunk.pos[i + 2];
		footCount++;
	}
	footX /= Math.max(1, footCount);
	footZ /= Math.max(1, footCount);
	const footY = low;
	const shrink = 1 / (high - low);

	const totalVerts = parts.reduce((s, p) => s + p.pos.length / 3, 0);
	const totalIndices = parts.reduce((s, p) => s + p.indices.length, 0);
	const positions = new Float32Array(totalVerts * 3);
	const normals = new Float32Array(totalVerts * 3);
	const uvs = new Float32Array(totalVerts * 2);
	const foliage = new Float32Array(totalVerts);
	const mergedIndices = new Uint32Array(totalIndices);

	let crownX = 0;
	let crownY = 0;
	let crownZ = 0;
	let crownCount = 0;
	let vOffset = 0;
	let iOffset = 0;

	for (const part of parts) {
		const vCount = part.pos.length / 3;
		for (let i = 0; i < vCount; i++) {
			const at = (vOffset + i) * 3;
			positions[at] = (part.pos[i * 3] - footX) * shrink;
			positions[at + 1] = (part.pos[i * 3 + 1] - footY) * shrink;
			positions[at + 2] = (part.pos[i * 3 + 2] - footZ) * shrink;
			normals[at] = part.norm[i * 3];
			normals[at + 1] = part.norm[i * 3 + 1];
			normals[at + 2] = part.norm[i * 3 + 2];
			uvs[(vOffset + i) * 2] = part.uv[i * 2];
			uvs[(vOffset + i) * 2 + 1] = part.uv[i * 2 + 1];
			if (part.isLeaves) {
				foliage[vOffset + i] = 1;
				crownX += positions[at];
				crownY += positions[at + 1];
				crownZ += positions[at + 2];
				crownCount++;
			}
		}
		for (let i = 0; i < part.indices.length; i++) {
			mergedIndices[iOffset + i] = vOffset + part.indices[i];
		}
		vOffset += vCount;
		iOffset += part.indices.length;
	}
	crownX /= Math.max(1, crownCount);
	crownY /= Math.max(1, crownCount);
	crownZ /= Math.max(1, crownCount);

	let reach = 0;
	for (let i = 0; i < totalVerts; i++) {
		if (foliage[i] === 0) continue;
		reach = Math.max(reach, Math.hypot(positions[i * 3] - crownX, positions[i * 3 + 2] - crownZ));
	}
	for (let i = 0; i < totalVerts; i++) {
		if (foliage[i] === 0) continue;
		let ox = positions[i * 3] - crownX;
		let oy = positions[i * 3 + 1] - crownY;
		let oz = positions[i * 3 + 2] - crownZ;
		const olen = Math.hypot(ox, oy, oz) || 1;
		const exposure = olen / (reach * 1.15) + oy / Math.max(0.2, 1 - crownY) / 2;
		foliage[i] = Math.min(1, Math.max(0.3, 0.3 + exposure * 0.7));
		ox /= olen;
		oy /= olen;
		oz /= olen;
		let nx = normals[i * 3];
		let ny = normals[i * 3 + 1];
		let nz = normals[i * 3 + 2];
		if (nx * ox + ny * oy + nz * oz < 0) {
			nx = -nx;
			ny = -ny;
			nz = -nz;
		}
		nx = nx * 0.45 + ox * 0.55;
		ny = ny * 0.45 + oy * 0.55 + 0.12;
		nz = nz * 0.45 + oz * 0.55;
		const nlen = Math.hypot(nx, ny, nz) || 1;
		normals[i * 3] = nx / nlen;
		normals[i * 3 + 1] = ny / nlen;
		normals[i * 3 + 2] = nz / nlen;
	}

	// Build a clean baked Document with 1 mesh, 1 primitive, identity node, meshopt compression.
	const outDoc = new Document();
	const buf = outDoc.createBuffer();
	const mat = outDoc.createMaterial("baked_tree").setDoubleSided(true);
	const prim = outDoc
		.createPrimitive()
		.setMaterial(mat)
		.setAttribute(
			"POSITION",
			outDoc.createAccessor().setType("VEC3").setArray(positions).setBuffer(buf)
		)
		.setAttribute(
			"NORMAL",
			outDoc.createAccessor().setType("VEC3").setArray(normals).setBuffer(buf)
		)
		.setAttribute(
			"TEXCOORD_0",
			outDoc.createAccessor().setType("VEC2").setArray(uvs).setBuffer(buf)
		)
		.setAttribute(
			"_FOLIAGE",
			outDoc.createAccessor().setType("SCALAR").setArray(foliage).setBuffer(buf)
		)
		.setIndices(outDoc.createAccessor().setType("SCALAR").setArray(mergedIndices).setBuffer(buf));

	const outMesh = outDoc.createMesh("tree").addPrimitive(prim);
	const outNode = outDoc.createNode("tree").setMesh(outMesh);
	outDoc.createScene("scene").addChild(outNode);

	await outDoc.transform(
		reorder({ encoder: MeshoptEncoder, target: "performance" }),
		quantize({
			quantizePosition: 14,
			quantizeNormal: 10,
			quantizeTexcoord: 12,
			quantizeGeneric: 8,
		})
	);
	outDoc
		.createExtension(EXTMeshoptCompression)
		.setRequired(true)
		.setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });

	await io.write(filePath, outDoc);
	const afterBytes = fs.statSync(filePath).size;
	console.log(
		`${spec.file}: ${beforeTris} -> ${totalIndices / 3} tris | ${(beforeBytes / 1024).toFixed(0)} KB -> ${(afterBytes / 1024).toFixed(0)} KB`
	);
}
