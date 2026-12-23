import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./globals.css";
import { AuthShell } from "@/components/auth/auth-shell";
import { MobileBack } from "@/components/mobile-back";
import { MobileTabBar } from "@/components/mobile-tab-bar";
import { SiteHeader } from "@/components/site-header";

// viewport-fit=cover lets env(safe-area-inset-bottom) report the real
// iPhone home-indicator inset, which the mobile tab bar and the chat
// composer pad against. Without it the inset is always 0.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const site = "https://polyagent.cloud";

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: "Poly",
  description: "A personal agent for your desktop: chat, Polypad tools, a cloud computer, local memory, routines, and an agent wallet. Live on Arbitrum and Robinhood Chain.",
  alternates: { canonical: site },
  openGraph: {
    type: "website",
    title: "Poly",
    description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
    url: site,
    siteName: "Poly",
    images: [{ url: "/og.webp", width: 1200, height: 630, alt: "Polyagent" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Poly",
    description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
    images: ["/og.webp"],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthShell>
          <div className="wrap">
            <SiteHeader />
            <MobileBack />
            {children}
            <footer className="site">
              <span>Poly is part of Polydash. Live on Arbitrum and Robinhood Chain. Contracts are unaudited.</span>
              <a href="/terms">Terms</a>
              <a href="/privacy">Privacy</a>
              <a href="https://polyagent.cloud">polyagent.cloud</a>
            </footer>
          </div>
          <MobileTabBar />
        </AuthShell>
      </body>
    </html>
  );
}
