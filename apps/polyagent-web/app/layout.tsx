import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./globals.css";
import { PrivyProviders } from "@/components/privy/privy-auth";
import { SiteHeader } from "@/components/site-header";
import { WalletProviders } from "@/components/wallet/wallet-auth";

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
    images: [{ url: "/og.webp", width: 1200, height: 630, alt: "Polyagent" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Polyagent",
    description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
    images: ["/og.webp"],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProviders>
          <PrivyProviders>
            <div className="wrap">
              <SiteHeader />
              {children}
              <footer className="site">
                <span>Polyagent is part of Polydash. Live on Arbitrum and Robinhood Chain. Contracts are unaudited.</span>
                <a href="https://polyagent.cloud">polyagent.cloud</a>
              </footer>
            </div>
          </PrivyProviders>
        </WalletProviders>
      </body>
    </html>
  );
}
