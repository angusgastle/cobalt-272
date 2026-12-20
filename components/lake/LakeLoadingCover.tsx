"use client";

import { type ReactNode, useEffect, useState } from "react";

interface LakeLoadingCoverProps {
	loading: boolean;
	/** 0-100: how far the scene has got. */
	progress: number;
	loadingText: string;
	ariaLabel: string;
	/** How long the cover takes to slide away, in milliseconds. */
	exitDuration?: number;
	zIndex?: number;
	className?: string;
	children: ReactNode;
}

/**
 * A black cover with a line of text and a thin progress bar. When loading
 * ends it slides off to the right and unmounts. The children render behind
 * it the whole time, so the scene is already composited when it shows.
 */
export default function LakeLoadingCover({
	loading,
	progress,
	loadingText,
	ariaLabel,
	exitDuration = 1250,
	zIndex = 40,
	className,
	children,
}: LakeLoadingCoverProps) {
	const [gone, setGone] = useState(false);
	const [shown, setShown] = useState(0);

	// Ease the bar toward the reported progress, and creep a little while waiting.
	useEffect(() => {
		if (!loading) return;
		const id = setInterval(() => {
			setShown((s) => Math.min(99, s + Math.max((progress - s) * 0.12, 0.05)));
		}, 50);
		return () => clearInterval(id);
	}, [loading, progress]);

	useEffect(() => {
		if (loading) {
			setGone(false);
			return;
		}
		const id = setTimeout(() => setGone(true), exitDuration);
		return () => clearTimeout(id);
	}, [loading, exitDuration]);

	return (
		<div className={className}>
			{!gone && (
				<div
					role="status"
					aria-label={ariaLabel}
					aria-live="polite"
					className="absolute inset-0 grid place-items-center bg-black text-white"
					style={{
						zIndex,
						transform: loading ? "translateX(0)" : "translateX(100%)",
						transition: `transform ${exitDuration}ms cubic-bezier(0.65, 0, 0.35, 1)`,
					}}
				>
					<div className="flex w-56 flex-col items-center gap-3">
						<span className="text-sm font-medium tracking-wide text-white/85">{loadingText}</span>
						<span className="block h-px w-full overflow-hidden bg-white/20">
							<span
								className="block h-full w-full origin-left bg-white"
								style={{ transform: `scaleX(${(loading ? shown : 100) / 100})` }}
							/>
						</span>
					</div>
				</div>
			)}
			<div className="h-full w-full">{children}</div>
		</div>
	);
}
