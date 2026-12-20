import { diffuseColor, float, normalView, positionViewDirection, vec3 } from "three/tsl";
import {
	type LightingModelDirectInput,
	MeshLambertNodeMaterial,
	MeshStandardNodeMaterial,
	type NodeBuilder,
	PhongLightingModel,
	PhysicalLightingModel,
} from "three/webgpu";
import type { FloatNode, Vec3Node } from "./types";

/**
 * Sunlight coming through thin leaves and blades: the glow of a canopy or a
 * reed bed seen against the sun.
 *
 * It is added inside the lighting model, not as emissive, because there the
 * light's colour already carries its shadow: a leaf deep inside a crown, or
 * a fern under the trees, stays dark, and only foliage the sun actually
 * reaches lights up from behind.
 */
const LEAF_TINT = vec3(1.15, 1.2, 0.5);

/** How much sunlight comes through tree and bush leaves, near and far. */
export const LEAF_TRANSLUCENCY = 2;

const throughLeaf = (lightDirection: Vec3Node, lightColor: Vec3Node, amount: FloatNode) => {
	// Strongest looking toward the light through the leaf...
	const into = positionViewDirection.dot(lightDirection.negate()).max(0).pow(2);
	// ...with a little reaching the side turned away from the light whatever
	// the view, since a leaf is thin.
	const back = normalView.dot(lightDirection).negate().max(0);
	return lightColor
		.mul(diffuseColor.rgb)
		.mul(LEAF_TINT)
		.mul(into.mul(0.8).add(back.mul(0.12)))
		.mul(amount)
		.mul(1 / Math.PI);
};

class TranslucentPhong extends PhongLightingModel {
	constructor(private readonly amount: FloatNode) {
		super(false);
	}

	direct(input: LightingModelDirectInput, builder: NodeBuilder) {
		super.direct(input, builder);
		(input.reflectedLight.directDiffuse as Vec3Node).addAssign(
			throughLeaf(input.lightDirection as Vec3Node, input.lightColor as Vec3Node, this.amount)
		);
	}
}

class TranslucentPhysical extends PhysicalLightingModel {
	constructor(private readonly amount: FloatNode) {
		super();
	}

	direct(input: LightingModelDirectInput, builder: NodeBuilder) {
		super.direct(input, builder);
		(input.reflectedLight.directDiffuse as Vec3Node).addAssign(
			throughLeaf(input.lightDirection as Vec3Node, input.lightColor as Vec3Node, this.amount)
		);
	}
}

/**
 * A Lambert material whose foliage lets sunlight through. `translucency`
 * scales the effect per fragment (0 for bark, about 1 for leaves).
 */
export class TranslucentLambertMaterial extends MeshLambertNodeMaterial {
	static get type() {
		return "TranslucentLambertMaterial";
	}

	translucency: FloatNode = float(1);

	setupLightingModel() {
		return new TranslucentPhong(this.translucency);
	}
}

/** The standard (PBR) material with the same transmitted sunlight. */
export class TranslucentStandardMaterial extends MeshStandardNodeMaterial {
	static get type() {
		return "TranslucentStandardMaterial";
	}

	translucency: FloatNode = float(1);

	setupLightingModel() {
		return new TranslucentPhysical(this.translucency);
	}
}
