/**
 * The hotspots on the lake: where each one sits, the message it shows when
 * the boat parks on it, and the collectible card it awards.
 *
 * Copy lives here so it can be edited without touching the scene. The card
 * artwork is drawn by scripts/lake/render-cards.mjs into public/lake/cards;
 * rerun that script after changing a card's name, motto or colours.
 */

export interface LakeHotspot {
	id: string;
	/** World position in metres. The mooring is near (-5, -7); north is -z. */
	x: number;
	z: number;
	/** Small label above the headline. */
	eyebrow: string;
	headline: string;
	body: string;
	card: {
		/** The badge name printed on the card. */
		name: string;
		/** One campy line under the badge. */
		motto: string;
		image: string;
	};
}

export const LAKE_CARD_BACK = "/lake/cards/back.png";

export const LAKE_HOTSPOTS: LakeHotspot[] = [
	{
		id: "spot-1",
		// Close enough to the bank to show in the opening view, near its
		// centre, as a hint that the lake has more to find. It lies on the
		// boat's way out of the bay (every spot there does: the bay is
		// narrow), so the engine arms hotspots only once the boat is under
		// way and clear of them: a boat heading out never parks here unless
		// the player comes back and stops on it. (Autopilot never opens one.)
		x: 0,
		z: -22,
		eyebrow: "Hotspot",
		headline: "Placeholder headline one.",
		body: "Placeholder copy. Replace this text in content/lake-hotspots.ts with whatever this hotspot should say when the boat parks on it.",
		card: {
			name: "Badge One",
			motto: "Placeholder motto for badge one.",
			image: "/lake/cards/spot-1.png",
		},
	},
	{
		id: "spot-2",
		x: -6,
		z: -98,
		eyebrow: "Hotspot",
		headline: "Placeholder headline two.",
		body: "Placeholder copy. Replace this text in content/lake-hotspots.ts with whatever this hotspot should say when the boat parks on it.",
		card: {
			name: "Badge Two",
			motto: "Placeholder motto for badge two.",
			image: "/lake/cards/spot-2.png",
		},
	},
	{
		id: "spot-3",
		x: -66,
		z: -152,
		eyebrow: "Hotspot",
		headline: "Placeholder headline three.",
		body: "Placeholder copy. Replace this text in content/lake-hotspots.ts with whatever this hotspot should say when the boat parks on it.",
		card: {
			name: "Badge Three",
			motto: "Placeholder motto for badge three.",
			image: "/lake/cards/spot-3.png",
		},
	},
	{
		id: "spot-4",
		x: 78,
		z: -172,
		eyebrow: "Hotspot",
		headline: "Placeholder headline four.",
		body: "Placeholder copy. Replace this text in content/lake-hotspots.ts with whatever this hotspot should say when the boat parks on it.",
		card: {
			name: "Badge Four",
			motto: "Placeholder motto for badge four.",
			image: "/lake/cards/spot-4.png",
		},
	},
	{
		id: "spot-5",
		x: 12,
		z: -272,
		eyebrow: "Hotspot",
		headline: "Placeholder headline five.",
		body: "Placeholder copy. Replace this text in content/lake-hotspots.ts with whatever this hotspot should say when the boat parks on it.",
		card: {
			name: "Badge Five",
			motto: "Placeholder motto for badge five.",
			image: "/lake/cards/spot-5.png",
		},
	},
];
