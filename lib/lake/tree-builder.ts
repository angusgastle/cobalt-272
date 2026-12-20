import {
	BufferAttribute,
	BufferGeometry,
	CylinderGeometry,
	Quaternion,
	Vector3,
} from "three/webgpu";

/** Collects quads and tubes into one geometry with a foliage flag per vertex. */
export class TreeBuilder {
	private positions: number[] = [];
	private normals: number[] = [];
	private uvs: number[] = [];
	private foliage: number[] = [];
	private indices: number[] = [];

	/**
	 * A flat foliage card. Corners run root-left, root-right, tip-left,
	 * tip-right. It shows the whole leaf sheet unless `cell` names one square
	 * of it (u and v of its bottom-left corner, then its size), which is
	 * drawn upright: root at the bottom of the square, tip at the top.
	 */
	card(corners: Vector3[], normal: Vector3, shade = 1, cell?: [number, number, number]) {
		const base = this.positions.length / 3;
		const cornerUv = cell
			? [
					[cell[0], cell[1]],
					[cell[0] + cell[2], cell[1]],
					[cell[0], cell[1] + cell[2]],
					[cell[0] + cell[2], cell[1] + cell[2]],
				]
			: [
					[0, 0],
					[0, 1],
					[1, 0],
					[1, 1],
				];
		corners.forEach((corner, i) => {
			this.positions.push(corner.x, corner.y, corner.z);
			this.normals.push(normal.x, normal.y, normal.z);
			this.uvs.push(cornerUv[i][0], cornerUv[i][1]);
			this.foliage.push(Math.min(1, Math.max(0.3, shade)));
		});
		this.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
	}

	/** A tapered wooden tube between two points, with bark tiling along it. */
	tube(from: Vector3, to: Vector3, radiusFrom: number, radiusTo: number, sides: number) {
		const axis = to.clone().sub(from);
		const length = axis.length();
		const tube = new CylinderGeometry(radiusTo, radiusFrom, length, sides, 1, true);
		tube.translate(0, length / 2, 0);
		tube.applyQuaternion(
			new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize())
		);
		tube.translate(from.x, from.y, from.z);
		const position = tube.getAttribute("position");
		const normal = tube.getAttribute("normal");
		const coords = tube.getAttribute("uv");
		const base = this.positions.length / 3;
		for (let i = 0; i < position.count; i++) {
			this.positions.push(position.getX(i), position.getY(i), position.getZ(i));
			this.normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
			this.uvs.push(coords.getX(i) * 2, coords.getY(i) * length * 14);
			this.foliage.push(0);
		}
		const index = tube.getIndex();
		if (index) for (let i = 0; i < index.count; i++) this.indices.push(base + index.getX(i));
		tube.dispose();
	}

	/** Scale the whole tree so that its top is at height 1. */
	fitHeight() {
		let top = 0;
		for (let i = 1; i < this.positions.length; i += 3) top = Math.max(top, this.positions[i]);
		for (let i = 0; i < this.positions.length; i++) this.positions[i] /= top;
	}

	build() {
		const geometry = new BufferGeometry();
		geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
		geometry.setAttribute("normal", new BufferAttribute(new Float32Array(this.normals), 3));
		geometry.setAttribute("uv", new BufferAttribute(new Float32Array(this.uvs), 2));
		geometry.setAttribute("foliage", new BufferAttribute(new Float32Array(this.foliage), 1));
		geometry.setIndex(this.indices);
		return geometry;
	}
}
