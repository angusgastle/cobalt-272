import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
	title: "Cobalt 272 — a WebGPU lake",
	description: "An open-source lake drawn live in the browser with WebGPU and Three.js.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
			<body className="min-h-screen bg-black">{children}</body>
		</html>
	);
}
