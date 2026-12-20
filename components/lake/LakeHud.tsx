"use client";

import { ArrowUp } from "lucide-react";
import { forwardRef, useImperativeHandle, useRef } from "react";
import type { LakeHud as LakeHudState } from "@/lib/lake/engine";
import { cn } from "@/lib/utils";

export interface LakeHudHandle {
	/** Called several times a second by the engine; writes straight to the DOM. */
	update: (hud: LakeHudState) => void;
}

interface LakeHudProps {
	found: number;
	total: number;
	onOpenCards: () => void;
}

/** Driving gauges: the way to the next hotspot, the boost tank, the badges. */
const LakeHud = forwardRef<LakeHudHandle, LakeHudProps>(function LakeHud(
	{ found, total, onOpenCards },
	ref
) {
	const arrowRef = useRef<HTMLSpanElement>(null);
	const distanceRef = useRef<HTMLSpanElement>(null);
	const tankRef = useRef<HTMLSpanElement>(null);
	const boostRef = useRef<HTMLSpanElement>(null);
	const shown = useRef(0);

	useImperativeHandle(ref, () => ({
		update: (hud) => {
			if (arrowRef.current && hud.nearest) {
				// Turn the short way round when the bearing crosses dead astern.
				const turn = Math.PI * 2;
				const step =
					((((hud.nearest.bearing - shown.current) % turn) + turn * 1.5) % turn) - Math.PI;
				shown.current += step;
				arrowRef.current.style.transform = `rotate(${shown.current}rad)`;
			}
			if (distanceRef.current && hud.nearest) {
				const metres = hud.nearest.distance;
				distanceRef.current.textContent =
					metres < 9 ? "Stop here" : `${Math.round(metres / 5) * 5} m`;
			}
			if (tankRef.current) tankRef.current.style.transform = `scaleX(${hud.boostReserve})`;
			if (boostRef.current) {
				boostRef.current.dataset.state = hud.boosting ? "on" : hud.drifting ? "drift" : "off";
			}
		},
	}));

	const done = found === total;

	return (
		<div className="pointer-events-auto absolute left-1/2 top-16 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full bg-black/40 py-1.5 pl-3.5 pr-1.5 text-white backdrop-blur-md md:top-8">
			{!done && (
				<span className="flex items-center gap-1.5" title="Nearest hotspot">
					<span
						ref={arrowRef}
						className="grid place-items-center transition-transform duration-150"
					>
						<ArrowUp size={15} strokeWidth={2.75} aria-hidden="true" />
					</span>
					<span ref={distanceRef} className="min-w-[3.6rem] text-xs font-medium tabular-nums">
						Hotspot
					</span>
				</span>
			)}
			<span
				ref={boostRef}
				data-state="off"
				className="group flex items-center gap-1.5"
				title="Boost: hold Shift"
			>
				<span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60 group-data-[state=drift]:text-[#a8e05f] group-data-[state=on]:text-[#f5e642]">
					Boost
				</span>
				<span className="block h-1.5 w-12 overflow-hidden rounded-full bg-white/20 sm:w-16">
					<span
						ref={tankRef}
						className="block h-full w-full origin-left rounded-full bg-white transition-transform duration-100 group-data-[state=on]:bg-[#f5e642]"
					/>
				</span>
			</span>
			<button
				type="button"
				onClick={onOpenCards}
				className={cn(
					"rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
					"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
					done ? "bg-[#e9ae35] text-[#17301f]" : "bg-white/10 hover:bg-white/20"
				)}
			>
				Badges {found}/{total}
			</button>
		</div>
	);
});

export default LakeHud;
