import {
	CanvasTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	SRGBColorSpace,
	type Texture,
	type TextureLoader,
} from "three/webgpu";
import { mulberry32 } from "./noise";

/*
 * Tree foliage is drawn on flat cards. The cut-out leaf sheets are
 * pre-baked offline into RGBA WebP textures (with bled mipmap skirts) by
 * scripts/lake/bake-foliage-textures.mjs so they upload straight to WebGPU
 * without main-thread getImageData/putImageData stalls. Procedural bough
 * and cluster cards for non-scan modes are assembled on a lightweight 2D
 * canvas from those pre-cut sheets.
 */

/** A region of an atlas, in 0..1 with y measured from the top. */
interface Sprite {
	x: number;
	y: number;
	w: number;
	h: number;
}

const loadImage = async (url: string) => {
	const image = new Image();
	image.decoding = "async";
	image.src = url;
	await image.decode();
	return image;
};

const newCanvas = (width: number, height: number, bleedColor: string) => {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("2D canvas is not available");
	// Pre-fill transparent foliage skirt colour is handled by GPU CanvasTexture;
	// keep canvas transparent with clean edges.
	context.clearRect(0, 0, width, height);
	void bleedColor;
	return { canvas, context };
};

const toCanvasTexture = (canvas: HTMLCanvasElement): Texture => {
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = SRGBColorSpace;
	texture.generateMipmaps = true;
	texture.minFilter = LinearMipmapLinearFilter;
	texture.magFilter = LinearFilter;
	texture.needsUpdate = true;
	return texture;
};

/** Darken what has been drawn so far, so later layers read as nearer. */
const shade = (context: CanvasRenderingContext2D, size: number, amount: number) => {
	context.save();
	context.globalCompositeOperation = "source-atop";
	context.fillStyle = `rgba(4, 12, 6, ${amount})`;
	context.fillRect(0, 0, size, size);
	context.restore();
};

// Fir twig atlas: each sprite is a frond with its stem at the bottom centre.
const FIR_SPRITES: Sprite[] = [
	{ x: 0.19, y: 0.04, w: 0.24, h: 0.28 },
	{ x: 0.65, y: 0.04, w: 0.29, h: 0.33 },
	{ x: 0.3, y: 0.4, w: 0.35, h: 0.38 },
	{ x: 0.63, y: 0.45, w: 0.33, h: 0.38 },
];

/**
 * A fir bough seen from above: stem along +x from the left edge (the
 * trunk end) to the right edge (the tip), fronds alternating either side.
 */
export const createFirBoughTexture = async (rgbaUrl: string, size = 512) => {
	const atlas = await loadImage(rgbaUrl);
	const { canvas, context } = newCanvas(size, size, "#1a2b14");
	const rand = mulberry32(307);

	const frond = (x: number, y: number, angle: number, length: number) => {
		const sprite = FIR_SPRITES[Math.floor(rand() * FIR_SPRITES.length)];
		const width = (length * sprite.w) / sprite.h;
		context.save();
		context.translate(x * size, y * size);
		// Sprites point up; rotate so "up" follows the requested angle.
		context.rotate(angle + Math.PI / 2);
		context.drawImage(
			atlas,
			sprite.x * atlas.width,
			sprite.y * atlas.height,
			sprite.w * atlas.width,
			sprite.h * atlas.height,
			(-width / 2) * size,
			-length * size,
			width * size,
			length * size
		);
		context.restore();
	};

	const layer = (count: number, lengthScale: number, spread: number) => {
		for (let i = 0; i < count; i++) {
			const t = i / (count - 1);
			const along = 0.02 + t * 0.7;
			const side = i % 2 === 0 ? 1 : -1;
			const length = (0.44 - t * 0.2) * lengthScale * (0.85 + rand() * 0.3);
			const angle = side * (spread + rand() * 0.35) * (1 - t * 0.35);
			frond(along, 0.5 + side * 0.01, angle, length);
		}
	};

	// Under layer, darker and wider, then the stem, then the top layer.
	layer(12, 1.05, 0.95);
	shade(context, size, 0.38);
	context.strokeStyle = "rgb(58, 40, 26)";
	context.lineCap = "round";
	context.lineWidth = size * 0.012;
	context.beginPath();
	context.moveTo(0, size * 0.5);
	context.lineTo(size * 0.8, size * 0.5);
	context.stroke();
	layer(10, 0.9, 0.7);
	// Leading shoot at the tip.
	frond(0.68, 0.5, 0, 0.32);

	return toCanvasTexture(canvas);
};

/**
 * A whole fir lying on its side (base at the left edge, tip at the right),
 * for the single-card trees that stand on the distant slopes.
 */
export const createFirTreeTexture = async (rgbaUrl: string, size = 256) => {
	const atlas = await loadImage(rgbaUrl);
	const { canvas, context } = newCanvas(size, size, "#1a2b14");
	const rand = mulberry32(523);

	context.strokeStyle = "rgb(46, 34, 24)";
	context.lineWidth = size * 0.022;
	context.beginPath();
	context.moveTo(0, size * 0.5);
	context.lineTo(size * 0.9, size * 0.5);
	context.stroke();

	const tiers = 16;
	for (let pass = 0; pass < 2; pass++) {
		for (let i = 0; i < tiers; i++) {
			const t = i / (tiers - 1);
			const along = 0.12 + t * 0.8;
			const reach = (0.4 - t * 0.34) * (0.85 + rand() * 0.3) * (pass === 0 ? 1 : 0.8);
			for (const side of [-1, 1]) {
				const sprite = FIR_SPRITES[Math.floor(rand() * FIR_SPRITES.length)];
				const width = (reach * sprite.w) / sprite.h;
				context.save();
				context.translate(along * size, size * 0.5);
				// Boughs point out from the trunk and droop back toward the base.
				context.rotate(side * (Math.PI / 2 + 0.3 + rand() * 0.2) + Math.PI / 2);
				context.drawImage(
					atlas,
					sprite.x * atlas.width,
					sprite.y * atlas.height,
					sprite.w * atlas.width,
					sprite.h * atlas.height,
					-width * size,
					-reach * size,
					width * 2 * size,
					reach * size
				);
				context.restore();
			}
		}
		if (pass === 0) shade(context, size, 0.4);
	}
	return toCanvasTexture(canvas);
};

// Broadleaf atlas: clean interiors of four leaves, each lying on its side.
const LEAF_SPRITES: Sprite[] = [
	{ x: 0.045, y: 0.185, w: 0.13, h: 0.085 },
	{ x: 0.255, y: 0.412, w: 0.14, h: 0.085 },
	{ x: 0.275, y: 0.532, w: 0.13, h: 0.085 },
	{ x: 0.055, y: 0.598, w: 0.13, h: 0.09 },
];

/** A roughly round spray of leaves with a ragged, see-through rim. */
export const createLeafClusterTexture = async (rgbaUrl: string, size = 512) => {
	const atlas = await loadImage(rgbaUrl);
	const { canvas, context } = newCanvas(size, size, "#233616");
	const rand = mulberry32(911);

	const leaf = (x: number, y: number, angle: number, length: number) => {
		const sprite = LEAF_SPRITES[Math.floor(rand() * LEAF_SPRITES.length)];
		const half = (length * size) / 2;
		const halfWidth = half * 0.52;
		context.save();
		context.translate(x * size, y * size);
		context.rotate(angle);
		// A pointed lens, slightly inside the photographed leaf, hides the
		// stubs and padding around each leaf in the atlas.
		context.beginPath();
		context.moveTo(-half, 0);
		context.quadraticCurveTo(0, -halfWidth * 1.9, half, 0);
		context.quadraticCurveTo(0, halfWidth * 1.9, -half, 0);
		context.clip();
		context.drawImage(
			atlas,
			sprite.x * atlas.width,
			sprite.y * atlas.height,
			sprite.w * atlas.width,
			sprite.h * atlas.height,
			-half,
			-halfWidth,
			half * 2,
			halfWidth * 2
		);
		context.restore();
	};

	const layer = (count: number, radius: number, length: number) => {
		for (let i = 0; i < count; i++) {
			// Denser toward the middle, thinning to single leaves at the rim.
			const r = radius * rand() ** 0.62;
			const a = rand() * Math.PI * 2;
			const x = 0.5 + Math.cos(a) * r;
			const y = 0.5 + Math.sin(a) * r * 0.94;
			// Leaves fan outward and hang a little.
			const angle = a + (rand() - 0.5) * 1.7 + 0.25;
			leaf(x, y, angle, length * (0.75 + rand() * 0.5));
		}
	};

	layer(340, 0.44, 0.064);
	shade(context, size, 0.5);
	layer(270, 0.41, 0.064);
	shade(context, size, 0.22);
	layer(180, 0.37, 0.068);

	return toCanvasTexture(canvas);
};

/**
 * Direct GPU load of an offline-baked RGBA WebP leaf sheet, with zero
 * main-thread pixel loops.
 */
export const createLeafAtlasTexture = async (loader: TextureLoader, rgbaUrl: string) => {
	const texture = await loader.loadAsync(rgbaUrl);
	texture.colorSpace = SRGBColorSpace;
	texture.generateMipmaps = true;
	texture.minFilter = LinearMipmapLinearFilter;
	texture.magFilter = LinearFilter;
	return texture;
};
