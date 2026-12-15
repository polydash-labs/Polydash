// Auth providers, mounted on auth routes only — and only when needed.
//
// The wallet SDKs (Reown AppKit + wagmi + react-query) and Privy are
// heavy (~840 KiB of wire JS between them). They used to load in the
// first-load JS of every app page (/chat, /credits, /credits/pay,
// /credits/usage) because this shell mounted the providers as soon as
// the route matched, so a signed-out visitor downloaded both SDKs
// before anything interactive existed (Dec 12 scan: ~1 MB wire JS on
// app pages vs ~150 KiB on marketing pages).
//
// Now the providers mount only when they are actually needed:
//   - a Polyagent session already exists in this browser (returning
//     user, or the desktop app handed one over with ?session=), or
//   - the user taps a sign-in button (the plain gate buttons in
//     sign-in-gate.tsx / site-header.tsx call `activate()`).
// Until then the page renders plain children with plain sign-in
// buttons, and neither SDK is in the first-load JS. Hovering or
// focusing a gate button prefetches the SDK chunks so the tap feels
// instant.
//
// No auth logic lives here — only when the providers render. The
// providers themselves, the sign-in panels, and the session exchange
// are untouched. One visible consequence: flipping `activated` moves
// the page inside the providers, so React remounts the page subtree
// once. That happens either right after first paint (returning user,
// before any interaction) or on the sign-in tap (signed-out panel,
// no state worth keeping), and every client re-reads its session from
// localStorage on mount, so nothing is lost.
//
// The provider imports MUST stay dynamic: a static import would put
// the SDKs back into the root-layout chunk that every page loads.

"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

const PrivyProviders = dynamic(
  () => import("@/components/privy/privy-auth").then((m) => m.PrivyProviders),
);
const WalletProviders = dynamic(
  () => import("@/components/wallet/wallet-auth").then((m) => m.WalletProviders),
);

/**
 * Warm the SDK chunks without mounting anything. Called on hover/focus
 * of a sign-in gate button so the providers are ready on tap.
 */
export function prefetchAuthSdks() {
  void import("@/components/privy/privy-auth");
  void import("@/components/wallet/wallet-auth");
}

/** Routes whose pages can sign someone in. /credits covers its sub-pages. */
const AUTH_ROUTES = ["/chat", "/credits", "/routines", "/desktop-signin"];

function isAuthRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

interface AuthActivation {
  /** True when the current route can sign someone in. */
  onAuthRoute: boolean;
  /** True once the wallet/Privy providers are mounted. */
  activated: boolean;
  /** Mount the providers (sign-in tap). No-op off auth routes. */
  activate: () => void;
}

const AuthActivationContext = createContext<AuthActivation>({
  onAuthRoute: false,
  activated: false,
  activate: () => {},
});

/** True when the current route can sign someone in. */
export function useIsAuthRoute(): boolean {
  return useContext(AuthActivationContext).onAuthRoute;
}

/** Provider activation state + the sign-in tap that mounts them. */
export function useAuthActivation(): AuthActivation {
  return useContext(AuthActivationContext);
}

function hasStoredSession(): boolean {
  try {
    if (localStorage.getItem("polyagent:session")) return true;
    return new URLSearchParams(window.location.search).has("session");
  } catch {
    return false;
  }
}

/**
 * Wraps the whole page (header included — the header's sign-in buttons
 * call usePrivy/useAccount, so they must sit inside the providers) in
 * the wallet + Privy providers once activated on an auth route, and
 * renders plain children otherwise.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const onAuthRoute = isAuthRoute(pathname);
  const [activated, setActivated] = useState(false);

  // Returning user (or ?session= handoff from the app): mount the
  // providers right away so the header and wallet-link helpers work
  // exactly as before. Signed-out visitors never pay for the SDKs.
  useEffect(() => {
    if (onAuthRoute && !activated && hasStoredSession()) setActivated(true);
  }, [onAuthRoute, activated]);

  const activate = useCallback(() => setActivated(true), []);
  const value: AuthActivation = { onAuthRoute, activated: onAuthRoute && activated, activate };

  if (!value.activated) {
    return <AuthActivationContext.Provider value={value}>{children}</AuthActivationContext.Provider>;
  }
  return (
    <AuthActivationContext.Provider value={value}>
      <WalletProviders>
        <PrivyProviders>{children}</PrivyProviders>
      </WalletProviders>
    </AuthActivationContext.Provider>
  );
}
