import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import LakeAbout from "./LakeAbout";
import LakeStage from "./LakeStage";
import { REPO_URL } from "@/content/site";

/**
 * A full-viewport WebGPU lake with a minimal
 * overlay. Everything a crawler or a browser without WebGPU needs is in
 * this server-rendered markup; the scene itself mounts in LakeStage.
 */
export default function LakeHome() {
	return (
		<section
			data-lenis-prevent
			className="relative h-dvh w-full overflow-hidden bg-black text-white"
		>
			<LakeStage />

			<header className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-4 transition-opacity duration-500 sm:p-8 [[data-lake-docked]_&]:invisible [[data-lake-docked]_&]:opacity-0">
				<Image src="/p-white.svg" alt="Phosphene" width={34} height={25} priority />
				<div className="pointer-events-auto">
					<LakeAbout />
				</div>
			</header>

			<div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 via-black/20 to-transparent px-4 pb-32 pt-32 transition-opacity duration-500 sm:px-8 sm:pb-8 [[data-lake-driving]_&]:invisible [[data-lake-driving]_&]:opacity-0">
				<div className="max-w-xl">
					<h1 className="text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl">
						Placeholder headline.
					</h1>
					<p className="mt-4 max-w-md text-base leading-relaxed text-white/85 sm:text-lg">
						Placeholder introduction. Replace this copy in components/lake/LakeHome.tsx.
					</p>
					<a
						href={REPO_URL}
						className="pointer-events-auto mt-6 inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-neutral-900 transition-colors hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
					>
						View on GitHub
						<ArrowUpRight size={16} aria-hidden="true" />
					</a>
				</div>
			</div>

			<noscript>
				{/* Without scripts nothing lifts the loading cover: take it away. */}
				<style>{`.lake-preloader > [role="status"]{display:none!important}`}</style>
				<p className="absolute inset-x-4 top-24 text-sm">
					A WebGPU lake by Angus Gastle. Source: <a href={REPO_URL}>{REPO_URL}</a>.
				</p>
			</noscript>
		</section>
	);
}
