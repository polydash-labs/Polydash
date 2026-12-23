// Site header with a mobile slide-in menu.
//
// The desktop nav is a single row of links. On a phone that row is wider
// than the viewport, which expands the layout viewport and clips the
// brand, hero, and headline (Dec 7: "lyagent", "Source" cut off, hero
// text clipped at the left). Below 800px the row is replaced by a
// hamburger that opens this panel instead; the desktop nav never renders
// on mobile, so nothing can overflow.
//
// The sign-in buttons are dynamic-imported (ssr:false) and only render
// on auth routes (/chat, /credits/*, /routines), where AuthShell mounts
// the wallet/Privy providers they need. On static pages the header
// shows a plain "Sign in" link to /chat instead, so no wallet SDK
// (Reown AppKit, wagmi, Privy) ships in those pages' first-load JS.
// Signed-in visitors on static pages instead see their balance: a
// stored session token plus one lightweight balance fetch answers
// that without any SDK (Dec 13, 2026 Grok live test: Home, Connectors
// and Approvals said "Sign in" to a signed-in user).
"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { prefetchAuthSdks, useAuthActivation } from "@/components/auth/auth-shell";

const HeaderPrivyButton = dynamic(
  () => import("@/components/privy/privy-auth").then((m) => m.HeaderPrivyButton),
  { ssr: false },
);
const HeaderWalletButton = dynamic(
  () => import("@/components/wallet/wallet-auth").then((m) => m.HeaderWalletButton),
  { ssr: false },
);

const LINKS = [
  { href: "/chat", label: "Chat" },
  { href: "/routines", label: "Routines" },
  { href: "/#features", label: "Features" },
  { href: "/connectors", label: "Connectors" },
  { href: "/approvals", label: "Approvals" },
  { href: "/credits/pay", label: "Top up" },
  { href: "/credits/usage", label: "Usage" },
  { href: "/pricing", label: "Pricing" },
  { href: "/privacy", label: "Privacy" },
  { href: "https://github.com/polydash-labs/Polydash/tree/main/apps/polyagent-desktop", label: "Source" },
];

/**
 * Sign-in area: the real Privy + wallet buttons on auth routes (where
 * the providers are mounted), a plain link to /chat everywhere else —
 * never a dead button, never a crash.
 */
/**
 * Balance for a signed-in visitor on a static page, or null when
 * signed out / unknown. Reads the stored session token and asks the
 * balance endpoint — no wallet/Privy SDK involved. A 401 means the
 * stored session is dead; the header falls back to "Sign in" (the
 * token itself is left alone — /chat owns session cleanup).
 */
function useStaticPageBalance(enabled: boolean): number | null {
  const [balanceCents, setBalanceCents] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let token = "";
    try {
      token = localStorage.getItem("polyagent:session") ?? "";
    } catch {
      token = "";
    }
    if (!token) return;
    let cancelled = false;
    fetch("/api/credits/balance", { headers: { authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const body = (await res.json().catch(() => ({}))) as { balanceCents?: unknown };
        if (!cancelled && typeof body.balanceCents === "number") {
          setBalanceCents(body.balanceCents);
        }
      })
      .catch(() => { /* offline/transient: keep the Sign in link */ });
    return () => { cancelled = true; };
  }, [enabled]);
  return balanceCents;
}

function HeaderSignIn() {
  const { onAuthRoute, activated, activate } = useAuthActivation();
  const staticBalanceCents = useStaticPageBalance(!onAuthRoute);
  if (!onAuthRoute) {
    if (staticBalanceCents !== null) {
      return (
        <Link className="btn" href="/credits" title="Your Poly credit balance">
          Balance ${(staticBalanceCents / 100).toFixed(2)}
        </Link>
      );
    }
    return (
      <Link className="btn" href="/chat">
        Sign in
      </Link>
    );
  }
  if (!activated) {
    // Plain buttons until tapped: the Privy/Reown SDKs load only when
    // the user actually starts signing in (see auth-shell.tsx). These
    // also server-render, so "Sign in" is in the page HTML.
    return (
      <>
        <button
          type="button"
          className="btn"
          onClick={activate}
          onMouseEnter={prefetchAuthSdks}
          onFocus={prefetchAuthSdks}
        >
          Sign in
        </button>{" "}
        <button
          type="button"
          className="btn"
          onClick={activate}
          onMouseEnter={prefetchAuthSdks}
          onFocus={prefetchAuthSdks}
        >
          Connect Wallet
        </button>
      </>
    );
  }
  return (
    <>
      <HeaderPrivyButton />
      <HeaderWalletButton />
    </>
  );
}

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
      <Link className="brand" href="/">
        <img src="/mascot-avatar.webp?v=2" alt="" width={44} height={44} style={{ borderRadius: "50%" }} />
        <strong>Polyagent</strong>
      </Link>
      <nav className="nav-desktop" aria-label="Main">
        {LINKS.map((link) =>
          link.href.startsWith("/") ? (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ) : (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ),
        )}
        <HeaderSignIn />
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
          {LINKS.map((link) =>
            link.href.startsWith("/") ? (
              <Link key={link.href} href={link.href} onClick={() => setOpen(false)}>
                {link.label}
              </Link>
            ) : (
              <a key={link.href} href={link.href} onClick={() => setOpen(false)}>
                {link.label}
              </a>
            ),
          )}
        </nav>
        <div className="menu-signin">
          <HeaderSignIn />
        </div>
      </div>
    </header>
  );
}
