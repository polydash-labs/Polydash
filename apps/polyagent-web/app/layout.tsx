import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./globals.css";
import { HeaderPrivyButton, PrivyProviders } from "@/components/privy/privy-auth";

const site = "https://polyagent.cloud";

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: "Polyagent",
  description: "A personal agent for your desktop: chat, Polypad tools, a cloud computer, local memory, routines, and an agent wallet. Live on Arbitrum and Robinhood Chain.",
  alternates: { canonical: site },
  openGraph: {
    title: "Polyagent",
    description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
    url: site,
    siteName: "Polyagent",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Polyagent" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Polyagent",
    description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="wrap">
          <header className="site">
            <a className="brand" href="/">
              <img src="/mascot.webp" alt="" width={40} height={40} />
              <strong>Polyagent</strong>
            </a>
            <nav>
              <a href="/#features">Features</a>
              <a href="/connectors">Connectors</a>
              <a href="/approvals">Approvals</a>
              <a href="/credits/pay">Top up</a>
              <a href="/pricing">Pricing</a>
              <a href="/privacy">Privacy</a>
              <a href="https://github.com/polydash-labs/Polydash/tree/main/apps/polyagent-desktop">Source</a>
              <HeaderPrivyButton />
            </nav>
          </header>
          <PrivyProviders>{children}</PrivyProviders>
          <footer className="site">
            <span>Polyagent is part of Polydash. Live on Arbitrum and Robinhood Chain. Contracts are unaudited.</span>
            <a href="https://polyagent.cloud">polyagent.cloud</a>
          </footer>
        </div>
      </body>
    </html>
  );
}
