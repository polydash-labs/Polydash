// Mobile bottom tab bar — the app-style navigation Jon asked for on
// Dec 12 ("mobile show look like muse has it setup here too").
//
// Rendered on every page but only VISIBLE at or below the 800px
// breakpoint (globals.css hides it above that, where the desktop nav
// row in site-header.tsx takes over — desktop navigation is unchanged).
// Five tabs: Home, Chat, Connectors, Credits, and More, which opens a sheet
// with the rest (Routines, Usage, Pricing, Approvals). Icons are
// inline SVG — no icon dependency, nothing added to the bundle beyond
// this file. The bar server-renders, so the tabs are in the HTML
// before any JS loads.
"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const MORE_LINKS = [
  { href: "/routines", label: "Routines", hint: "Scheduled check-ins" },
  { href: "/credits/usage", label: "Usage", hint: "What each reply cost" },
  { href: "/pricing", label: "Pricing", hint: "Poly credits, plainly" },
  { href: "/approvals", label: "Approvals", hint: "Nothing sends without you" },
];

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M9.5 21v-6h5v6" />
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}

function ConnectorsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </svg>
  );
}

function CreditsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v10M15 9.2c-.6-.8-1.7-1.2-3-1.2-1.7 0-3 .9-3 2 0 2.7 6 1.5 6 4 0 1.1-1.3 2-3 2-1.3 0-2.4-.5-3-1.3" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

export function MobileTabBar() {
  const pathname = usePathname() ?? "";
  const [moreOpen, setMoreOpen] = useState(false);

  // Close the sheet on navigation and on Escape; lock body scroll
  // while it is open, same as the header menu.
  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [moreOpen]);

  const onHome = pathname === "/";
  const onChat = pathname === "/chat" || pathname.startsWith("/chat/");
  const onConnectors = pathname === "/connectors" || pathname.startsWith("/connectors/");
  // Usage lives in the More sheet, so it highlights More, not Credits.
  const onCredits =
    (pathname === "/credits" || pathname.startsWith("/credits/")) && pathname !== "/credits/usage";
  const onMore = MORE_LINKS.some((link) => pathname === link.href || pathname.startsWith(`${link.href}/`));

  const tabClass = (active: boolean) => `tabbar-tab${active ? " tabbar-tab-on" : ""}`;

  return (
    <>
      {moreOpen && (
        <div className="tabbar-backdrop" aria-hidden="true" onClick={() => setMoreOpen(false)} />
      )}
      <div
        className={`tabbar-sheet${moreOpen ? " tabbar-sheet-open" : ""}`}
        role="dialog"
        aria-label="More"
        aria-hidden={!moreOpen}
      >
        <div className="tabbar-sheet-grip" aria-hidden="true" />
        <nav aria-label="More">
          {MORE_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="tabbar-sheet-link"
              aria-current={pathname === link.href ? "page" : undefined}
              onClick={() => setMoreOpen(false)}
            >
              <span className="tabbar-sheet-label">{link.label}</span>
              <span className="tabbar-sheet-hint">{link.hint}</span>
            </a>
          ))}
        </nav>
      </div>
      <nav className="tabbar" aria-label="Main">
        <a href="/" className={tabClass(onHome)} aria-current={onHome ? "page" : undefined}>
          <HomeIcon />
          <span>Home</span>
        </a>
        <a href="/chat" className={tabClass(onChat)} aria-current={onChat ? "page" : undefined}>
          <ChatIcon />
          <span>Chat</span>
        </a>
        <a href="/connectors" className={tabClass(onConnectors)} aria-current={onConnectors ? "page" : undefined}>
          <ConnectorsIcon />
          <span>Connectors</span>
        </a>
        <a href="/credits" className={tabClass(onCredits)} aria-current={onCredits ? "page" : undefined}>
          <CreditsIcon />
          <span>Credits</span>
        </a>
        <button
          type="button"
          className={tabClass(onMore || moreOpen)}
          aria-expanded={moreOpen}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen(!moreOpen)}
        >
          <MoreIcon />
          <span>More</span>
        </button>
      </nav>
    </>
  );
}
