"use client";

import { useCallback, useRef } from "react";

interface LakeDrivePadProps {
	/** Throttle and helm, each from -1 to 1. Forward and left are positive. */
	onInput: (throttle: number, helm: number) => void;
}

const REACH = 44; // how far the thumb can pull the knob, in pixels
const DEAD = 0.18; // ignore a thumb resting near the centre

/** A thumb stick for steering the boat on a touch screen. */
export default function LakeDrivePad({ onInput }: LakeDrivePadProps) {
	const knobRef = useRef<HTMLSpanElement>(null);
	const held = useRef(false);

	const move = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const rect = e.currentTarget.getBoundingClientRect();
			let x = (e.clientX - (rect.left + rect.width / 2)) / REACH;
			let y = (e.clientY - (rect.top + rect.height / 2)) / REACH;
			const length = Math.hypot(x, y);
			if (length > 1) {
				x /= length;
				y /= length;
			}
			if (knobRef.current) {
				knobRef.current.style.transform = `translate(${x * REACH}px, ${y * REACH}px)`;
			}
			const live = (v: number) => (Math.abs(v) < DEAD ? 0 : v);
			onInput(live(-y), live(-x));
		},
		[onInput]
	);
	const release = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			held.current = false;
			if (e.currentTarget.hasPointerCapture(e.pointerId)) {
				e.currentTarget.releasePointerCapture(e.pointerId);
			}
			if (knobRef.current) knobRef.current.style.transform = "";
			onInput(0, 0);
		},
		[onInput]
	);

	return (
		<div
			role="application"
			aria-label="Steering pad: push up to go, down to reverse, sideways to turn"
			className="pointer-events-auto relative grid size-32 touch-none select-none place-items-center rounded-full bg-black/35 ring-1 ring-white/25 backdrop-blur-md"
			onPointerDown={(e) => {
				held.current = true;
				try {
					e.currentTarget.setPointerCapture(e.pointerId);
				} catch {
					// Without capture the pad still follows a thumb that stays on it.
				}
				move(e);
			}}
			onPointerMove={(e) => {
				if (held.current) move(e);
			}}
			onPointerUp={release}
			onPointerCancel={release}
		>
			<span
				ref={knobRef}
				className="size-12 rounded-full bg-white/85 shadow-lg transition-transform duration-75"
			/>
		</div>
	);
}
