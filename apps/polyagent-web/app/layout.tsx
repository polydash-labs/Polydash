import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Polyagent",
  description: "A personal agent for your desktop: chat, Polypad tools, a cloud computer, local memory, routines, and an Arbitrum agent wallet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="wrap">
          <header className="site">
            <a className="brand" href="/">
              <span className="mark">P</span>
              <strong>Polyagent</strong>
            </a>
            <nav>
              <a href="/#features">Features</a>
              <a href="/approvals">Approvals</a>
              <a href="/privacy">Privacy</a>
              <a href="https://github.com/polydash-labs/Polydash/tree/main/apps/polyagent-desktop">Source</a>
            </nav>
          </header>
          {children}
          <footer className="site">
            <span>Polyagent is part of Polydash. Contracts are unaudited.</span>
            <span>MIT</span>
          </footer>
        </div>
      </body>
    </html>
  );
}
