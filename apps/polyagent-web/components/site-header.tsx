// Site header with a mobile slide-in menu.
//
// The desktop nav is a single row of links. On a phone that row is wider
// than the viewport, which expands the layout viewport and clips the
// brand, hero, and headline (Dec 7: "lyagent", "Source" cut off, hero
// text clipped at the left). Below 800px the row is replaced by a
// hamburger that opens this panel instead; the desktop nav never renders
// on mobile, so nothing can overflow.
"use client";

import { useEffect, useState } from "react";
import { HeaderPrivyButton } from "@/components/privy/privy-auth";
import { HeaderWalletButton } from "@/components/wallet/wallet-auth";

const LINKS = [
  { href: "/chat", label: "Chat" },
  { href: "/#features", label: "Features" },
  { href: "/connectors", label: "Connectors" },
  { href: "/approvals", label: "Approvals" },
  { href: "/credits/pay", label: "Top up" },
  { href: "/credits/usage", label: "Usage" },
  { href: "/pricing", label: "Pricing" },
  { href: "/privacy", label: "Privacy" },
  { href: "https://github.com/polydash-labs/Polydash/tree/main/apps/polyagent-desktop", label: "Source" },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open ]);

  return (
    <header className="site">
      <a className="brand" href="/">
        <img src="/mascot.webp" alt="" width={40} height={40} />
        <strong>Polyagent</strong>
      </a>
      <nav className="nav-desktop" aria-label="Main">
        {LINKS.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
        <HeaderPrivyButton />
        <HeaderWalletButton />
      </nav>
      <button
        type="button"
        className="menu-button"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true" />
        <span aria-hidden="true" />
        <span aria-hidden="true" />
      </button>
      {open && <div className="menu-backdrop" aria-hidden="true" onClick={() => setOpen(false)} />}
      <div className={`menu-panel${open ? " menu-panel-open" : ""}`} role="dialog" aria-label="Menu" aria-hidden={!open}>
        <button type="button" className="menu-close" aria-label="Close menu" onClick={() => setOpen(false)}>
          <span aria-hidden="true">&times;</span>
        </button>
        <nav className="menu-nav" aria-label="Menu">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} onClick={() => setOpen(false)}>
              {link.label}
            </a>
          ))}
        </nav>
        <div className="menu-signin">
          <HeaderPrivyButton />
          <HeaderWalletButton />
        </div>
      </div>
    </header>
  );
}
