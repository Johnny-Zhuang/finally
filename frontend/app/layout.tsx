import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/archivo/wdth.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "FinAlly trading workstation",
  description: "Live prices, a simulated portfolio and an AI trading assistant.",
};

export const viewport: Viewport = { themeColor: "#0d1117", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
