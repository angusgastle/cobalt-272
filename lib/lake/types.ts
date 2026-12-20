import type { Color, Node, UniformNode, Vector3, Vector4 } from "three/webgpu";

/**
 * How the broadleaf trees are made: `cards` are loose photo cards round
 * a centre, `grown` are branched in code with leaves hung on the twigs,
 * and `scan` is a scanned tree. The last two draw distant trees as
 * impostors of the near ones.
 */
export type TreeMode = "cards" | "grown" | "scan";
export const TREE_MODES: TreeMode[] = ["cards", "grown", "scan"];

export type FloatNode = Node<"float">;
export type Vec2Node = Node<"vec2">;
export type Vec3Node = Node<"vec3">;
export type FloatUniform = UniformNode<"float", number>;
export type Vec3Uniform = UniformNode<"vec3", Vector3>;
export type Vec4Uniform = UniformNode<"vec4", Vector4>;
export type ColorUniform = UniformNode<"color", Color>;
