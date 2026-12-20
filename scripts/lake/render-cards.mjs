/**
 * Draws the Lake Edition collectible cards and writes them as PNGs to
 * public/lake/cards. Run on macOS (the lettering uses SignPainter, Futura
 * Condensed and Phosphate, which ship with it):
 *
 *   node scripts/lake/render-cards.mjs
 *
 * Names and mottos are kept in step with content/lake-hotspots.ts by hand:
 * edit both, then rerun.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/lake/cards");
const W = 630;
const H = 880;

const INK = {
	pine: "#21432e",
	sage: "#8fae78",
	red: "#a8362a",
	mustard: "#e9ae35",
	cream: "#ebe3cf",
	teal: "#2b5a63",
	night: "#17301f",
};

const CARDS = [
	{
		id: "spot-1",
		no: 1,
		name: "Badge One",
		motto: "Placeholder motto for badge one.",
		field: INK.pine,
		patch: INK.mustard,
		ribbon: INK.red,
		ink: INK.cream,
		dark: INK.night,
		icon: "compass",
	},
	{
		id: "spot-2",
		no: 2,
		name: "Badge Two",
		motto: "Placeholder motto for badge two.",
		field: INK.red,
		patch: INK.cream,
		ribbon: INK.pine,
		ink: INK.cream,
		dark: "#6d1f17",
		icon: "knot",
	},
	{
		id: "spot-3",
		no: 3,
		name: "Badge Three",
		motto: "Placeholder motto for badge three.",
		field: INK.sage,
		patch: INK.pine,
		ribbon: INK.red,
		ink: INK.cream,
		dark: INK.pine,
		icon: "paddles",
	},
	{
		id: "spot-4",
		no: 4,
		name: "Badge Four",
		motto: "Placeholder motto for badge four.",
		field: INK.mustard,
		patch: INK.pine,
		ribbon: INK.red,
		ink: INK.cream,
		dark: "#9a6a12",
		icon: "fire",
	},
	{
		id: "spot-5",
		no: 5,
		name: "Badge Five",
		motto: "Placeholder motto for badge five.",
		field: INK.teal,
		patch: INK.cream,
		ribbon: INK.mustard,
		ink: INK.cream,
		dark: "#173a41",
		icon: "north",
		ribbonInk: INK.night,
	},
];

/** Deterministic speckle, like ink spatter on a printed patch sheet. */
const speckle = (seed, colour, count = 150) => {
	let s = seed * 9301 + 49297;
	const rand = () => {
		s = (s * 9301 + 49297) % 233280;
		return s / 233280;
	};
	let out = "";
	for (let i = 0; i < count; i++) {
		const x = 46 + rand() * (W - 92);
		const y = 46 + rand() * (H - 92);
		const r = 0.8 + rand() * rand() * 3.4;
		out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${colour}" opacity="${(0.12 + rand() * 0.2).toFixed(2)}"/>`;
	}
	return out;
};

const ICONS = {
	compass: (c) => `
		<circle r="118" fill="none" stroke="${INK.red}" stroke-width="13"/>
		<circle r="96" fill="${INK.cream}"/>
		<circle r="96" fill="none" stroke="${c.dark}" stroke-width="3" stroke-dasharray="3 9.57"/>
		${[0, 90, 180, 270].map((a) => `<path d="M0 -92 V-72" stroke="${c.dark}" stroke-width="7" stroke-linecap="round" transform="rotate(${a})"/>`).join("")}
		<g transform="rotate(32)">
			<path d="M0 -80 L21 0 H-21 Z" fill="${INK.red}"/>
			<path d="M0 80 L21 0 H-21 Z" fill="${c.dark}"/>
		</g>
		<circle r="11" fill="${INK.mustard}" stroke="${c.dark}" stroke-width="4"/>
		<text y="-126" text-anchor="middle" font-family="Futura-CondensedExtraBold" font-size="34" fill="${c.dark}">N</text>`,
	knot: (c) => {
		const rope =
			"M-128 44 C-70 44 -46 -6 0 -6 C52 -6 78 -74 28 -86 C-18 -96 -34 -40 0 -6 C34 28 18 86 -28 76 C-78 64 -52 -6 0 -6 C46 -6 70 44 128 44";
		return `
		<path d="${rope}" fill="none" stroke="${c.dark}" stroke-width="40" stroke-linecap="round"/>
		<path d="${rope}" fill="none" stroke="${INK.mustard}" stroke-width="28" stroke-linecap="round"/>
		<path d="${rope}" fill="none" stroke="${c.dark}" stroke-width="28" stroke-dasharray="2.5 13" opacity="0.5"/>
		<rect x="-150" y="26" width="26" height="36" rx="5" fill="${INK.red}" stroke="${c.dark}" stroke-width="5"/>
		<rect x="124" y="26" width="26" height="36" rx="5" fill="${INK.red}" stroke="${c.dark}" stroke-width="5"/>`;
	},
	paddles: (c) => {
		const paddle = `
			<rect x="-8" y="-112" width="16" height="150" rx="8" fill="${INK.mustard}"/>
			<rect x="-21" y="-124" width="42" height="18" rx="9" fill="${INK.mustard}"/>
			<path d="M-8 30 C-36 44 -38 108 0 126 C38 108 36 44 8 30 Z" fill="${INK.cream}"/>
			<path d="M-27 74 H27" stroke="${INK.red}" stroke-width="13"/>
			<path d="M-22 94 H22" stroke="${INK.red}" stroke-width="7"/>`;
		return `
		<g transform="rotate(34)">${paddle}</g>
		<g transform="rotate(-34)">${paddle}</g>
		<circle r="21" fill="${INK.red}" stroke="${INK.cream}" stroke-width="6"/>
		<path d="M0 -11 L3.2 -3.4 11 -3.4 4.8 1.6 7 9.5 0 4.8 -7 9.5 -4.8 1.6 -11 -3.4 -3.2 -3.4Z" fill="${INK.cream}"/>`;
	},
	fire: () => `
		<path d="M0 -128 C46 -72 96 -40 82 30 C72 84 34 102 0 102 C-34 102 -72 84 -82 30 C-92 -14 -52 -30 -44 -74 C-22 -62 -10 -84 0 -128 Z" fill="${INK.red}"/>
		<path d="M4 -62 C34 -28 58 -6 50 38 C44 76 22 90 0 90 C-24 90 -46 74 -50 40 C-54 12 -30 2 -24 -24 C-10 -16 0 -32 4 -62 Z" fill="${INK.mustard}"/>
		<path d="M2 6 C18 24 28 38 24 58 C20 78 10 84 0 84 C-12 84 -22 76 -24 60 C-26 44 -12 38 -10 24 C-4 28 0 20 2 6 Z" fill="${INK.cream}"/>
		<g stroke-linecap="round">
			<path d="M-104 76 L104 128" stroke="${INK.night}" stroke-width="34"/>
			<path d="M104 76 L-104 128" stroke="${INK.night}" stroke-width="34"/>
			<path d="M-104 76 L104 128" stroke="#8a5a2b" stroke-width="24"/>
			<path d="M104 76 L-104 128" stroke="#a06a34" stroke-width="24"/>
		</g>
		<circle cx="-104" cy="76" r="8" fill="${INK.cream}" opacity="0.7"/>
		<circle cx="104" cy="76" r="8" fill="${INK.cream}" opacity="0.7"/>`,
	north: (c) => `
		<path d="M-140 96 L-62 -18 L-28 30 L22 -48 L140 96 Z" fill="${INK.pine}"/>
		<path d="M-62 -18 L-84 14 L-64 6 L-52 22 L-40 12 Z" fill="${INK.cream}" stroke="${INK.pine}" stroke-width="3"/>
		<path d="M22 -48 L-6 -4 L12 -14 L26 6 L40 -12 L56 -4 Z" fill="${INK.cream}" stroke="${INK.pine}" stroke-width="3"/>
		<path d="M-150 96 H150" stroke="${c.dark}" stroke-width="10" stroke-linecap="round"/>
		<path d="M-112 118 H-30 M4 118 H112 M-60 138 H60" stroke="${INK.teal}" stroke-width="8" stroke-linecap="round"/>
		<g transform="translate(-74 -92)">
			<path d="M0 -44 L9 -9 L44 0 L9 9 L0 44 L-9 9 L-44 0 L-9 -9 Z" fill="${INK.red}"/>
			<path d="M0 -20 L5 -5 L20 0 L5 5 L0 20 L-5 5 L-20 0 L-5 -5 Z" fill="${INK.mustard}" transform="rotate(45)"/>
		</g>`,
};

const star = (x, y, size, fill) =>
	`<path transform="translate(${x} ${y}) scale(${size / 11})" d="M0 -11 L3.2 -3.4 11 -3.4 4.8 1.6 7 9.5 0 4.8 -7 9.5 -4.8 1.6 -11 -3.4 -3.2 -3.4Z" fill="${fill}"/>`;

const front = (c) => {
	const nameSize = c.name.length > 12 ? 96 : c.name.length > 10 ? 106 : 122;
	const ribbonInk = c.ribbonInk ?? INK.cream;
	return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
	<rect width="${W}" height="${H}" fill="${INK.cream}"/>
	<rect x="26" y="26" width="${W - 52}" height="${H - 52}" rx="26" fill="${c.field}"/>
	${speckle(c.no, c.dark)}
	${speckle(c.no + 20, INK.cream, 60)}
	<rect x="42" y="42" width="${W - 84}" height="${H - 84}" rx="15" fill="none" stroke="${INK.cream}" stroke-width="3" stroke-dasharray="11 8" opacity="0.85"/>

	<text x="${W / 2}" y="112" text-anchor="middle" font-family="Futura-CondensedExtraBold" font-size="35" letter-spacing="5" fill="${INK.cream}">LAKE CLUB</text>
	<g fill="${INK.cream}" opacity="0.9">
		<rect x="150" y="131" width="120" height="4" rx="2"/>
		<rect x="360" y="131" width="120" height="4" rx="2"/>
	</g>
	${star(W / 2 - 26, 133, 9, INK.cream)}${star(W / 2, 133, 12, c.ribbon === INK.mustard ? INK.mustard : INK.cream)}${star(W / 2 + 26, 133, 9, INK.cream)}

	<g transform="translate(${W / 2} 372)">
		<circle r="196" fill="${c.dark}" opacity="0.55" transform="translate(7 9)"/>
		<circle r="196" fill="${INK.cream}"/>
		<circle r="180" fill="${c.patch}"/>
		<circle r="167" fill="none" stroke="${c.patch === INK.cream ? c.dark : INK.cream}" stroke-width="3" stroke-dasharray="9 7" opacity="0.8"/>
		<g transform="translate(0 ${c.icon === "north" ? -8 : c.icon === "fire" ? -4 : 0})">${ICONS[c.icon](c)}</g>
	</g>

	<g transform="translate(${W - 118} 196) rotate(12)">
		<circle r="50" fill="${c.dark}" opacity="0.5" transform="translate(4 5)"/>
		<circle r="50" fill="${c.ribbon}" stroke="${INK.cream}" stroke-width="6"/>
		<text y="-10" text-anchor="middle" font-family="Futura-CondensedExtraBold" font-size="19" letter-spacing="2" fill="${ribbonInk}">BADGE</text>
		<text y="30" text-anchor="middle" font-family="Phosphate-Inline" font-size="44" fill="${ribbonInk}">${c.no}/5</text>
	</g>

	<g transform="translate(${W / 2} 668) rotate(-4)">
		<text text-anchor="middle" font-family="SignPainter-HouseScript" font-size="${nameSize}" fill="${c.dark}" transform="translate(5 6)">${c.name}</text>
		<text text-anchor="middle" font-family="SignPainter-HouseScript" font-size="${nameSize}" fill="${INK.cream}">${c.name}</text>
	</g>

	<g transform="translate(${W / 2} 742)">
		<path d="M-262 -4 l-26 31 l26 31 h44 v-62 Z" fill="${c.dark}"/>
		<path d="M262 -4 l26 31 l-26 31 h-44 v-62 Z" fill="${c.dark}"/>
		<rect x="-240" y="-14" width="480" height="62" rx="6" fill="${c.ribbon}"/>
		<rect x="-232" y="-6" width="464" height="46" rx="3" fill="none" stroke="${ribbonInk}" stroke-width="2" stroke-dasharray="7 6" opacity="0.6"/>
		<text y="27" text-anchor="middle" font-family="Futura-CondensedMedium" font-size="25" letter-spacing="1.6" fill="${ribbonInk}">${c.motto.toUpperCase()}</text>
	</g>

	<text x="${W / 2}" y="826" text-anchor="middle" font-family="Futura-CondensedExtraBold" font-size="19" letter-spacing="5" fill="${INK.cream}" opacity="0.9">PLACEHOLDER  ★  COBALT-272</text>
</svg>`;
};

const back = () => `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
	<defs>
		<path id="ring-top" d="M${W / 2 - 172} ${H / 2} a172 172 0 0 1 344 0"/>
		<path id="ring-bottom" d="M${W / 2 - 198} ${H / 2} a198 198 0 0 0 396 0"/>
		<pattern id="plaid" width="56" height="56" patternUnits="userSpaceOnUse">
			<rect width="56" height="56" fill="${INK.pine}"/>
			<rect width="28" height="56" fill="${INK.night}" opacity="0.5"/>
			<rect width="56" height="28" fill="${INK.night}" opacity="0.5"/>
			<path d="M42 0 V56 M0 42 H56" stroke="${INK.mustard}" stroke-width="2" opacity="0.55"/>
		</pattern>
	</defs>
	<rect width="${W}" height="${H}" fill="${INK.cream}"/>
	<rect x="26" y="26" width="${W - 52}" height="${H - 52}" rx="26" fill="url(#plaid)"/>
	<rect x="42" y="42" width="${W - 84}" height="${H - 84}" rx="15" fill="none" stroke="${INK.cream}" stroke-width="3" stroke-dasharray="11 8" opacity="0.85"/>
	<g transform="translate(${W / 2} ${H / 2})">
		<circle r="236" fill="${INK.night}" opacity="0.6" transform="translate(7 9)"/>
		<circle r="236" fill="${INK.cream}"/>
		<circle r="220" fill="${INK.red}"/>
		<circle r="206" fill="none" stroke="${INK.cream}" stroke-width="3" stroke-dasharray="9 7" opacity="0.85"/>
		<circle r="138" fill="${INK.cream}"/>
		<circle r="124" fill="${INK.pine}"/>
		<g transform="translate(-71 -58) scale(0.5)">
			<path d="M98.0337 173.423C98.0337 187.424 98.0337 201.153 98.0337 215C65.2603 215 32.7018 215 0 215C0 173.446 0 131.988 0 90.3154C69.3569 90.3154 138.63 90.3154 208.023 90.3154C208.023 87.3083 208.023 84.5269 208.023 81.5079C138.714 81.5079 69.4405 81.5079 0.0119462 81.5079C0.0119462 54.2651 0.0119462 27.26 0.0119462 0.00528269C0.776342 0.00528269 1.5049 0.00528269 2.22152 0.00528269C80.1062 0.00528269 157.991 -0.00660336 235.876 0.00528269C251.844 0.00528269 265.974 5.0212 277.607 16.0396C286.792 24.7401 291.903 35.4495 291.939 48.227C291.999 73.2114 291.844 98.184 291.999 123.168C292.095 139.654 285.084 152.396 272.017 162.012C261.316 169.892 249.121 173.423 235.852 173.423" fill="${INK.cream}"/>
		</g>
	</g>
	<text font-family="Futura-CondensedExtraBold" font-size="40" letter-spacing="7" fill="${INK.cream}"><textPath href="#ring-top" startOffset="50%" text-anchor="middle">LAKE CLUB</textPath></text>
	<text font-family="Futura-CondensedExtraBold" font-size="30" letter-spacing="6" fill="${INK.cream}"><textPath href="#ring-bottom" startOffset="50%" text-anchor="middle">★ COLLECT ALL FIVE ★</textPath></text>
	<text x="${W / 2}" y="130" text-anchor="middle" font-family="SignPainter-HouseScript" font-size="74" fill="${INK.cream}">Official Badge</text>
	<text x="${W / 2}" y="792" text-anchor="middle" font-family="Futura-CondensedExtraBold" font-size="22" letter-spacing="5" fill="${INK.cream}">PLACEHOLDER  ★  COBALT-272</text>
</svg>`;

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1.2 });
const render = async (name, svg) => {
	await page.setContent(`<body style="margin:0;background:${INK.cream}">${svg}</body>`);
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({ path: path.join(OUT, `${name}.png`) });
	console.log(`wrote ${name}.png`);
};
for (const card of CARDS) await render(card.id, front(card));
await render("back", back());
await browser.close();
