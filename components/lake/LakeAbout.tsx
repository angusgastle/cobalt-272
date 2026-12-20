"use client";

import { X } from "lucide-react";
import { useRef } from "react";
import { AUTHOR, REPO_URL } from "@/content/site";

export default function LakeAbout() {
	const dialogRef = useRef<HTMLDialogElement>(null);

	return (
		<>
			<button
				type="button"
				onClick={() => dialogRef.current?.showModal()}
				className="rounded-full bg-white/10 px-4 py-2 text-sm font-medium text-white backdrop-blur-md transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
			>
				About
			</button>
			<dialog
				ref={dialogRef}
				aria-labelledby="lake-about-title"
				className="m-auto w-[min(92vw,30rem)] rounded-3xl bg-neutral-950/90 p-7 text-white backdrop-blur-xl backdrop:bg-black/50"
			>
				<div className="mb-4 flex items-start justify-between gap-4">
					<h2 id="lake-about-title" className="text-2xl font-semibold tracking-tight">
						About this lake.
					</h2>
					<button
						type="button"
						aria-label="Close"
						onClick={() => dialogRef.current?.close()}
						className="rounded-full p-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
					>
						<X size={18} aria-hidden="true" />
					</button>
				</div>
				<p className="mb-3 text-[15px] leading-relaxed text-white/85">
					Cobalt 272 is an open-source lake drawn live in your browser with WebGPU and Three.js.
					Take the boat out, find the hotspots and collect their badges.
				</p>
				<p className="mb-5 text-[15px] leading-relaxed text-white/85">
					Made by {AUTHOR}. The source is on GitHub under the MIT licence:{" "}
					<a
						href={REPO_URL}
						className="underline decoration-white/40 underline-offset-4 hover:decoration-white"
					>
						github.com/angusgastle/cobalt-272
					</a>
					.
				</p>
				<p className="text-xs leading-relaxed text-white/55">
					Third-party models and textures are CC0 from Poly Haven; see public/lake/CREDITS.md. Move
					over the water to make ripples.
				</p>
			</dialog>
		</>
	);
}
