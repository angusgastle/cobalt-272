"use client";

import Image from "next/image";
import { type PointerEvent, useState } from "react";

interface LakeBadgeCardProps {
	image: string;
	backImage: string;
	alt: string;
	width?: number;
	radius?: number;
}

/** A collectible badge: tilts toward the pointer and flips over when pressed. */
export default function LakeBadgeCard({
	image,
	backImage,
	alt,
	width = 160,
	radius = 8,
}: LakeBadgeCardProps) {
	const [flipped, setFlipped] = useState(false);
	const [tilt, setTilt] = useState({ x: 0, y: 0 });

	const onMove = (e: PointerEvent<HTMLButtonElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		setTilt({
			x: ((e.clientY - r.top) / r.height - 0.5) * -14,
			y: ((e.clientX - r.left) / r.width - 0.5) * 14,
		});
	};

	const face = "absolute inset-0 overflow-hidden [backface-visibility:hidden]";

	return (
		<button
			type="button"
			aria-label={alt}
			aria-pressed={flipped}
			onClick={() => setFlipped((f) => !f)}
			onPointerMove={onMove}
			onPointerLeave={() => setTilt({ x: 0, y: 0 })}
			className="block aspect-[63/88] [perspective:800px] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
			style={{ width, borderRadius: radius }}
		>
			<span
				className="relative block h-full w-full transition-transform duration-500 [transform-style:preserve-3d] motion-reduce:transition-none"
				style={{
					transform: `rotateX(${tilt.x}deg) rotateY(${tilt.y + (flipped ? 180 : 0)}deg)`,
				}}
			>
				<span className={`${face} shadow-lg shadow-black/40`} style={{ borderRadius: radius }}>
					<Image src={image} alt="" fill sizes={`${width}px`} className="object-cover" />
				</span>
				<span className={`${face} [transform:rotateY(180deg)]`} style={{ borderRadius: radius }}>
					<Image src={backImage} alt="" fill sizes={`${width}px`} className="object-cover" />
				</span>
			</span>
		</button>
	);
}
