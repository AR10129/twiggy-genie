import { Instrument_Serif, JetBrains_Mono, Unbounded, Work_Sans } from "next/font/google";

// Downloaded at build time and served by the app itself.
const display = Unbounded({ subsets: ["latin"], weight: ["700", "900"], variable: "--f-display" });
const voice = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--f-voice" });
// This font has no ₹. Without the resized fallback, that sign comes from the system monospace font at the right size.
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--f-mono", adjustFontFallback: false });
const body = Work_Sans({ subsets: ["latin"], variable: "--f-body" });

export const fontVariables = [display, voice, mono, body].map((font) => font.variable).join(" ");
