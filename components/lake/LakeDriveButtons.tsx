"use client";

import { useCallback, useRef } from "react";

interface LakeDriveButtonsProps {
	/** Which of the two buttons are being held. */
	onAssist: (drift: boolean, boost: boolean) => void;
}

/** Hold-to-drift and hold-to-boost for touch screens: Space and Shift for thumbs. */
export default function LakeDriveButtons({ onAssist }: LakeDriveButtonsProps) {
	const held = useRef({ drift: false, boost: false });

	const set = useCallback(
		(which: "drift" | "boost", on: boolean) => {
			held.current[which] = on;
			onAssist(held.current.drift, held.current.boost);
		},
		[onAssist]
	);

	const button = (which: "drift" | "boost", label: string, hint: string) => (
		<button
			type="button"
			aria-label={hint}
			className="pointer-events-auto grid size-16 touch-none select-none place-items-center rounded-full bg-black/35 text-[11px] font-semibold uppercase tracking-[0.12em] text-white ring-1 ring-white/25 backdrop-blur-md active:bg-white active:text-neutral-900"
			onPointerDown={(e) => {
				try {
					e.currentTarget.setPointerCapture(e.pointerId);
				} catch {
					// Without capture the button still works while the thumb stays on it.
				}
				set(which, true);
			}}
			onPointerUp={() => set(which, false)}
			onPointerCancel={() => set(which, false)}
			onLostPointerCapture={() => set(which, false)}
			onContextMenu={(e) => e.preventDefault()}
		>
			{label}
		</button>
	);

	return (
		<div className="flex items-end gap-3">
			{button("drift", "Drift", "Hold while turning to turn tighter")}
			{button("boost", "Boost", "Hold for a burst of speed")}
		</div>
	);
}
