#!/usr/bin/env node
/**
 * Bake foliage cut-out RGBA textures offline into compressed WebP files.
 *
 *   node scripts/lake/bake-foliage-textures.mjs
 *
 * Pre-combines colour + alpha sheets with the exact edge-tightening and
 * mipmap bleed-prevention colour skirt from foliage-textures.ts so the
 * browser can upload decoded RGBA WebP images straight to WebGPU textures
 * without 1024x1024 2D-canvas getImageData/putImageData stalls on the main thread.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEX_DIR = path.resolve("public/lake/textures");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lake-tex-"));

const readRaw = (imgPath, expectedW, expectedH) => {
	const rawPath = path.join(tmpDir, `${path.basename(imgPath)}.rgba`);
	execFileSync("magick", [imgPath, "-depth", "8", `rgba:${rawPath}`]);
	const buf = fs.readFileSync(rawPath);
	if (buf.length !== expectedW * expectedH * 4) {
		throw new Error(`Unexpected buffer size for ${imgPath}: ${buf.length}`);
	}
	return new Uint8Array(buf);
};

const getDims = (imgPath) => {
	const out = execFileSync("magick", ["identify", "-format", "%w %h", imgPath], {
		encoding: "utf8",
	});
	const [w, h] = out.trim().split(" ").map(Number);
	return { w, h };
};

const SHEETS = [
	{ name: "leaves", out: "leaves-rgba.webp" },
	{ name: "jacaranda-leaves", out: "jacaranda-leaves-rgba.webp" },
	{ name: "fir-twig", out: "fir-twig-rgba.webp" },
];

for (const sheet of SHEETS) {
	const colPath = path.join(TEX_DIR, `${sheet.name}.jpg`);
	const alphaPath = path.join(TEX_DIR, `${sheet.name}-alpha.jpg`);
	const { w, h } = getDims(colPath);
	const col = readRaw(colPath, w, h);
	const mask = readRaw(alphaPath, w, h);

	// 1. Cut out + tighten alpha mask
	for (let i = 0; i < col.length; i += 4) {
		const a = Math.min(1, Math.max(0, (mask[i] / 255 - 0.55) / 0.3));
		col[i + 3] = Math.round(a * a * (3 - 2 * a) * 255);
	}

	// 2. Average opaque foliage RGB and bleed darkened average into transparent pixels
	// so smaller mipmap levels never pick up black or white fringes.
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	for (let i = 0; i < col.length; i += 4) {
		if (col[i + 3] > 200) {
			r += col[i];
			g += col[i + 1];
			b += col[i + 2];
			n++;
		}
	}
	n = Math.max(1, n);
	for (let i = 0; i < col.length; i += 4) {
		const keep = Math.min(1, col[i + 3] / 170);
		col[i] = Math.round(col[i] * keep + (r / n) * 0.75 * (1 - keep));
		col[i + 1] = Math.round(col[i + 1] * keep + (g / n) * 0.75 * (1 - keep));
		col[i + 2] = Math.round(col[i + 2] * keep + (b / n) * 0.75 * (1 - keep));
	}

	const rawOut = path.join(tmpDir, `${sheet.name}-out.rgba`);
	const pngOut = path.join(tmpDir, `${sheet.name}-out.png`);
	const webpOut = path.join(TEX_DIR, sheet.out);
	fs.writeFileSync(rawOut, col);
	execFileSync("magick", ["-size", `${w}x${h}`, "-depth", "8", `rgba:${rawOut}`, pngOut]);
	execFileSync("cwebp", ["-q", "84", "-alpha_q", "90", "-exact", pngOut, "-o", webpOut], {
		stdio: "ignore",
	});

	const before = fs.statSync(colPath).size + fs.statSync(alphaPath).size;
	const after = fs.statSync(webpOut).size;
	console.log(
		`${sheet.out} (${w}x${h}): ${(before / 1024).toFixed(0)} KB (2 JPGs) -> ${(after / 1024).toFixed(0)} KB (1 RGBA WebP)`
	);
}

fs.rmSync(tmpDir, { recursive: true, force: true });
