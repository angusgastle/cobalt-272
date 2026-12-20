"use client";

import { REPO_URL } from "@/content/site";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef } from "react";
import type { LakeHotspot } from "@/content/lake-hotspots";

interface LakeHotspotPanelProps {
	hotspot: LakeHotspot;
	/** Which of the hotspots have been collected, in lake order, for the dots. */
	progress: boolean[];
	/** True the first time this hotspot is visited: the badge is being awarded. */
	fresh: boolean;
	onClose: () => void;
}

/**
 * What the page adds while the boat is parked on a hotspot. The message and
 * the badge are on the screen standing in the lake (lib/lake/screen.ts); this
 * is the cinema bars, the controls, and the same words for screen readers.
 */
export default function LakeHotspotPanel({
	hotspot,
	progress,
	fresh,
	onClose,
}: LakeHotspotPanelProps) {
	const continueRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		// Wait out the camera move before taking focus, so a key still held
		// from parking the boat does not land on the button.
		const timer = window.setTimeout(() => continueRef.current?.focus(), 900);
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("keydown", onKey);
		};
	}, [onClose]);

	const found = progress.filter(Boolean).length;

	return (
		<div className="pointer-events-none absolute inset-0 z-10">
			<div className="lake-bar" data-edge="top" aria-hidden="true" />
			<div className="lake-bar" data-edge="bottom" aria-hidden="true" />

			<div
				role="dialog"
				aria-labelledby="lake-hotspot-title"
				aria-describedby="lake-hotspot-body"
				className="absolute inset-x-3 bottom-5 flex justify-center sm:bottom-[calc(7dvh+1.25rem)]"
			>
				<div className="sr-only">
					<p>{hotspot.eyebrow}</p>
					<h2 id="lake-hotspot-title">{hotspot.headline}</h2>
					<p id="lake-hotspot-body">{hotspot.body}</p>
					<p>
						{fresh ? "New badge earned: " : "Badge: "}
						{hotspot.card.name}. {hotspot.card.motto}
					</p>
				</div>
				<div className="lake-ornament lake-glass pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-[1.75rem] py-2 pl-5 pr-2 text-white">
					<span
						className="flex items-center gap-2"
						role="img"
						aria-label={`${found} of ${progress.length} badges found`}
					>
						{progress.map((done, index) => (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length, never reordered
								key={index}
								className={
									done ? "size-2 rounded-full bg-[#e9ae35]" : "size-2 rounded-full bg-white/30"
								}
							/>
						))}
						<span className="text-xs text-white/80">
							{found}/{progress.length}
						</span>
					</span>
					<a
						href={REPO_URL}
						className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm font-medium text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
					>
						View on GitHub
						<ArrowUpRight size={15} aria-hidden="true" />
					</a>
					<button
						ref={continueRef}
						type="button"
						onClick={onClose}
						className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-neutral-900 transition-colors hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
					>
						Keep exploring
					</button>
				</div>
			</div>
		</div>
	);
}
