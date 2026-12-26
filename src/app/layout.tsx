import type { Metadata, Viewport } from "next";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie: order food by asking",
  description: "Order food in plain language from Twiggy's own chat or any MCP-capable AI assistant.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#fff6cc" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
