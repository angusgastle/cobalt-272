import { float, mix, smoothstep, texture, uniform, uv, vec2, vec3 } from "three/tsl";
import {
	CanvasTexture,
	DoubleSide,
	LinearFilter,
	LinearMipmapLinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	PlaneGeometry,
	type Scene,
	SRGBColorSpace,
	Vector2,
	Vector4,
} from "three/webgpu";
import type { FloatUniform } from "./types";

/** What a hotspot shows on the screen. */
export interface ScreenContent {
	eyebrow: string;
	headline: string;
	body: string;
	/** The badge artwork, a 63:88 card. */
	image: string;
	/** The badge has just been won. */
	fresh: boolean;
	/** For example "2 of 5 badges". */
	tally: string;
}

/** Where the screen stands, in world metres. */
export interface ScreenPlacement {
	x: number;
	z: number;
	/** Radians about the vertical axis: the way the screen faces. */
	facing: number;
	width: number;
	/** Height of the bottom edge above the water. */
	bottom: number;
	/** `wide` is a panorama; `tall` stacks the badge under the words. */
	layout: "wide" | "tall";
}

export interface HotspotScreen {
	show: (content: ScreenContent, placement: ScreenPlacement) => void;
	hide: () => void;
	update: (dt: number) => void;
	dispose: () => void;
}

const LAYOUTS = {
	wide: { w: 2048, h: 660 },
	tall: { w: 1024, h: 1180 },
};

const FONT = "Gellix, ui-sans-serif, system-ui, sans-serif";

const wrap = (context: CanvasRenderingContext2D, text: string, width: number) => {
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(/\s+/)) {
		const next = line ? `${line} ${word}` : word;
		if (line && context.measureText(next).width > width) {
			lines.push(line);
			line = word;
		} else {
			line = next;
		}
	}
	if (line) lines.push(line);
	return lines;
};

/**
 * The hotspot screen: a cinema-sized pane of dark glass standing in the lake
 * beyond the boat, the way a window hangs in a room in a spatial computer.
 * It is part of the scene, so the boat passes in front of it, it shifts with
 * the camera, and the water carries its reflection.
 */
export const createHotspotScreen = (scene: Scene, timeNode: FloatUniform): HotspotScreen => {
	const canvas = document.createElement("canvas");
	canvas.width = LAYOUTS.wide.w;
	canvas.height = LAYOUTS.wide.h;
	const context = canvas.getContext("2d");
	const map = new CanvasTexture(canvas);
	map.colorSpace = SRGBColorSpace;
	map.generateMipmaps = true;
	map.minFilter = LinearMipmapLinearFilter;
	map.magFilter = LinearFilter;
	map.anisotropy = 8;

	const size = uniform(new Vector2(30, 9.7));
	const reveal = uniform(0);
	/** The badge's place on the screen in uv: x, y of its lower-left, then width, height. */
	const badgeRect = uniform(new Vector4(0, 0, 0, 0));

	const material = new MeshBasicNodeMaterial();
	material.transparent = true;
	// Writing depth lets the light-shaft and mist passes treat the screen as
	// a solid thing 30 m away, instead of fogging it like the far shore.
	material.depthWrite = true;
	material.alphaTest = 0.02;
	material.side = DoubleSide;
	material.fog = false;

	// Rounded corners, cut in metres so they stay round at any screen shape.
	const p = uv().sub(0.5).mul(size);
	const radius = float(1.1);
	const q = p.abs().sub(size.mul(0.5)).add(radius);
	const outside = q.max(0).length().add(q.x.max(q.y).min(0)).sub(radius);
	const inside = smoothstep(0.03, -0.03, outside);
	// A bright lip where the glass edge catches the light, strongest on top.
	const lip = smoothstep(-0.2, -0.03, outside).mul(uv().y.mul(0.7).add(0.3));

	const content = texture(map, uv());
	// A band of foil light that slides across the badge.
	const inBadge = uv()
		.sub(badgeRect.xy)
		.div(badgeRect.zw.max(vec2(0.0001, 0.0001)));
	const onBadge = smoothstep(0.0, 0.02, inBadge.x)
		.mul(smoothstep(1.0, 0.98, inBadge.x))
		.mul(smoothstep(0.0, 0.02, inBadge.y))
		.mul(smoothstep(1.0, 0.98, inBadge.y));
	const sweep = inBadge.x.add(inBadge.y.mul(0.6)).sub(timeNode.mul(0.22)).fract();
	const band = smoothstep(0.0, 0.12, sweep).mul(smoothstep(0.3, 0.12, sweep));
	const foil = vec3(
		sweep.mul(6.28).sin().mul(0.5).add(0.5),
		sweep.mul(6.28).add(2.1).sin().mul(0.5).add(0.5),
		sweep.mul(6.28).add(4.2).sin().mul(0.5).add(0.5)
	)
		.mul(band)
		.mul(onBadge)
		.mul(0.3);

	const glass = vec3(0.012, 0.016, 0.019);
	material.colorNode = mix(glass.mul(uv().y.mul(1.4).add(0.6)), content.rgb.mul(1.15), content.a)
		.add(vec3(0.5, 0.56, 0.6).mul(lip).mul(0.28))
		.add(foil);
	// Solid, not see-through: the sky behind is many times brighter than
	// anything on the screen, and even a tenth of it would wash the words out.
	material.opacityNode = inside.mul(reveal);

	const geometry = new PlaneGeometry(1, 1);
	const mesh = new Mesh(geometry, material);
	mesh.name = "hotspot-screen";
	mesh.visible = false;
	mesh.renderOrder = 12;
	mesh.frustumCulled = false;
	scene.add(mesh);

	const images = new Map<string, HTMLImageElement>();
	let shown: { content: ScreenContent; layout: "wide" | "tall" } | null = null;
	let target = 0;
	let amount = 0;
	let restY = 0;

	const paint = () => {
		if (!context || !shown) return;
		const { content: c, layout } = shown;
		const { w, h } = LAYOUTS[layout];
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		context.clearRect(0, 0, w, h);
		context.textBaseline = "alphabetic";
		const wide = layout === "wide";
		const pad = wide ? 96 : 76;

		// The badge: right-hand side of a panorama, foot of a tall screen.
		const cardH = wide ? h - 176 : 470;
		const cardW = (cardH * 63) / 88;
		const cardX = wide ? w - pad - cardW : (w - cardW) / 2;
		const cardY = wide ? (h - cardH) / 2 - 16 : h - cardH - 70;
		badgeRect.value.set(cardX / w, 1 - (cardY + cardH) / h, cardW / w, cardH / h);
		const image = images.get(c.image);
		context.save();
		context.shadowColor = "rgba(0,0,0,0.55)";
		context.shadowBlur = 40;
		context.shadowOffsetY = 16;
		context.beginPath();
		context.roundRect(cardX, cardY, cardW, cardH, 16);
		context.fillStyle = "#ebe3cf";
		context.fill();
		context.restore();
		if (image?.complete && image.naturalWidth) {
			context.save();
			context.beginPath();
			context.roundRect(cardX, cardY, cardW, cardH, 16);
			context.clip();
			context.drawImage(image, cardX, cardY, cardW, cardH);
			context.restore();
		}
		if (c.fresh) {
			context.save();
			context.translate(cardX + 10, cardY + 6);
			context.rotate(-0.2);
			context.font = `800 ${wide ? 30 : 28}px ${FONT}`;
			const label = "NEW BADGE!";
			const lw = context.measureText(label).width + 40;
			context.fillStyle = "#e9ae35";
			context.beginPath();
			context.roundRect(-lw / 2, -30, lw, 54, 10);
			context.fill();
			context.fillStyle = "#17301f";
			context.textAlign = "center";
			context.fillText(label, 0, 9);
			context.restore();
		}
		context.textAlign = "center";
		context.font = `500 ${wide ? 25 : 24}px ${FONT}`;
		context.fillStyle = "rgba(255,255,255,0.7)";
		context.fillText(c.tally.toUpperCase(), cardX + cardW / 2, cardY + cardH + 44);

		// The words.
		const textX = wide ? pad : w / 2;
		const textW = wide ? cardX - pad * 1.9 : w - pad * 2;
		context.textAlign = wide ? "left" : "center";
		const headSize = wide ? 88 : 72;
		const bodySize = wide ? 37 : 34;
		context.font = `600 ${headSize}px ${FONT}`;
		const head = wrap(context, c.headline, textW);
		context.font = `400 ${bodySize}px ${FONT}`;
		const body = wrap(context, c.body, Math.min(textW, wide ? 1120 : textW));
		const headLead = headSize * 1.06;
		const bodyLead = bodySize * 1.45;
		const block = 30 + 34 + head.length * headLead + 26 + body.length * bodyLead;
		let y = wide ? (h - block) / 2 + 30 : pad + 30;

		context.font = `600 26px ${FONT}`;
		context.fillStyle = "rgba(255,255,255,0.72)";
		try {
			context.letterSpacing = "5px";
		} catch {
			// Older canvases: untracked capitals still read fine.
		}
		context.fillText(c.eyebrow.toUpperCase(), textX, y);
		try {
			context.letterSpacing = "-1.5px";
		} catch {}
		y += 34;
		context.font = `600 ${headSize}px ${FONT}`;
		context.fillStyle = "#ffffff";
		for (const line of head) {
			y += headLead;
			context.fillText(line, textX, y - headSize * 0.2);
		}
		try {
			context.letterSpacing = "0px";
		} catch {}
		y += 26;
		context.font = `400 ${bodySize}px ${FONT}`;
		context.fillStyle = "rgba(255,255,255,0.9)";
		for (const line of body) {
			y += bodyLead;
			context.fillText(line, textX, y - bodySize * 0.4);
		}
		map.needsUpdate = true;
	};

	const load = (src: string) => {
		if (images.has(src)) return;
		const image = new Image();
		image.decoding = "async";
		image.onload = () => {
			if (shown?.content.image === src) paint();
		};
		image.src = src;
		images.set(src, image);
	};

	return {
		show: (content, placement) => {
			shown = { content, layout: placement.layout };
			const { w, h } = LAYOUTS[placement.layout];
			const height = (placement.width * h) / w;
			size.value.set(placement.width, height);
			mesh.scale.set(placement.width, height, 1);
			restY = placement.bottom + height / 2;
			mesh.position.set(placement.x, restY, placement.z);
			mesh.rotation.set(0, placement.facing, 0);
			load(content.image);
			paint();
			// The site's typeface may still be arriving: repaint once it has.
			void document.fonts?.load(`600 88px ${FONT}`).then(() => {
				if (shown?.content === content) paint();
			});
			target = 1;
			mesh.visible = true;
		},
		hide: () => {
			target = 0;
		},
		update: (dt) => {
			if (!mesh.visible) return;
			amount += (target - amount) * (1 - Math.exp(-dt * (target ? 2.4 : 5)));
			if (target === 0 && amount < 0.01) {
				amount = 0;
				mesh.visible = false;
				shown = null;
			}
			const eased = amount * amount * (3 - 2 * amount);
			reveal.value = eased;
			// It rises a little out of the mist as it arrives.
			mesh.position.y = restY - (1 - eased) * 1.6;
		},
		dispose: () => {
			scene.remove(mesh);
			geometry.dispose();
			material.dispose();
			map.dispose();
		},
	};
};
