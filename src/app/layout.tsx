import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-fallback",
  display: "swap"
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0e15"
};

export const metadata: Metadata = {
  title: "Hypershot Weapon Analyzer",
  description: "Tier analysis, Perfection Tier, 200 HP TTK simulation, and 10-shot spread telemetry for Roblox Hypershot weapons"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <head>
        <link
          rel="stylesheet"
          href="https://cdn-font.hyperos.mi.com/font/css?family=MiSans:300,400,500,600,700:Latin&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
