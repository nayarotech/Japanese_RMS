import { Inter } from "next/font/google";

/**
 * Inter (self-hosted by next/font) for Latin letters and numerals, matching the RMS.
 *
 * Japanese uses the platform's own high-quality Japanese fonts (Hiragino on Apple devices, Noto Sans CJK on Android,
 * BIZ UDPGothic / Yu Gothic / Meiryo on Windows) instead of a web font. Measured with Lighthouse (mobile): loading
 * Noto Sans JP through next/font added a 100 KB render-blocking @font-face stylesheet (≈120 unicode-range slices,
 * 99.9% unused per page) and pushed first paint past 5 s on a throttled connection. See README, "Fonts".
 */
export const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
