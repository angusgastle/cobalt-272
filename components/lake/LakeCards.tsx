"use client";

import { X } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef } from "react";
import LakeBadgeCard from "./LakeBadgeCard";
import { LAKE_CARD_BACK, LAKE_HOTSPOTS } from "@/content/lake-hotspots";

interface LakeCardsProps {
	collected: readonly string[];
	open: boolean;
	onClose: () => void;
}

/** The badge collection: every card found so far, and the gaps still to fill. */
export default function LakeCards({ collected, open, onClose }: LakeCardsProps) {
	const ref = useRef<HTMLDialogElement>(null);
	// The cards mount only while the dialog is open.
	useEffect(() => {
		const dialog = ref.current;
		if (open && dialog && !dialog.open) dialog.showModal();
	}, [open]);
	const found = LAKE_HOTSPOTS.filter((spot) => collected.includes(spot.id)).length;

	return (
		<dialog
			ref={ref}
			aria-labelledby="lake-cards-title"
			onClose={onClose}
			className="lake-glass m-auto max-h-[92dvh] w-[min(94vw,62rem)] overflow-y-auto rounded-[2rem] p-6 text-white backdrop:bg-black/55 sm:rounded-[2.75rem] sm:p-9"
		>
			<div className="mb-6 flex items-start justify-between gap-4">
				<div>
					<p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/70">
						Lake Club
					</p>
					<h2
						id="lake-cards-title"
						className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl"
					>
						{found === LAKE_HOTSPOTS.length
							? "Every badge earned."
							: `${found} of ${LAKE_HOTSPOTS.length} badges earned.`}
					</h2>
					<p className="mt-2 max-w-md text-sm leading-relaxed text-white/80">
						{found === LAKE_HOTSPOTS.length
							? "You have paddled the whole lake. Press a badge to flip it."
							: "Park the boat on a ring of disturbed water to earn its badge."}
					</p>
				</div>
				<form method="dialog">
					<button
						type="submit"
						aria-label="Close"
						className="rounded-full p-2 text-white/75 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
					>
						<X size={18} aria-hidden="true" />
					</button>
				</form>
			</div>

			<ul className="grid grid-cols-2 justify-items-center gap-5 sm:grid-cols-3 lg:grid-cols-5">
				{LAKE_HOTSPOTS.map((spot) => (
					<li key={spot.id} className="flex w-full max-w-[160px] flex-col items-center gap-2">
						{collected.includes(spot.id) ? (
							open ? (
								<LakeBadgeCard
									image={spot.card.image}
									backImage={LAKE_CARD_BACK}
									alt={`${spot.card.name} badge: ${spot.card.motto} Press to flip.`}
									radius={8}
									width={160}
								/>
							) : (
								<div className="aspect-[63/88] w-full" />
							)
						) : (
							<div className="relative aspect-[63/88] w-full overflow-hidden rounded-lg opacity-45 grayscale">
								<Image src={LAKE_CARD_BACK} alt="" fill sizes="160px" className="object-cover" />
								<span className="absolute inset-0 grid place-items-center bg-black/45 text-4xl font-bold text-white/80">
									?
								</span>
							</div>
						)}
						<span className="text-center text-xs text-white/80">
							{collected.includes(spot.id) ? spot.card.name : "Not found yet"}
						</span>
					</li>
				))}
			</ul>
		</dialog>
	);
}
