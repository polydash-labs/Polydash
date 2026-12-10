// Auth providers, mounted on auth routes only.
//
// The wallet SDKs (Reown AppKit + wagmi + react-query) and Privy are
// heavy: they used to load on every route because the root layout
// mounted <WalletProviders> and <PrivyProviders> unconditionally.
// This shell mounts them only where a page actually signs someone in
// (/chat, /credits/pay, /credits/usage) or mounts a Privy sign-in panel
// (/credits/admin, /routines). Static pages (home, pricing, privacy,
// connectors, approvals) render with no providers and no wallet SDKs
// in their first-load JS; the header there degrades to a plain
// "Sign in" link to /chat (see site-header.tsx).
//
// No auth logic lives here — only where the providers render. The
// providers themselves, the sign-in panels, and the session exchange
// are untouched.
//
// The provider imports MUST stay dynamic: a static import would put
// the SDKs back into the root-layout chunk that every page loads, and
// the route check would only decide whether they mount, not whether
// they ship (verified: the first version of this shell with static
// imports left static pages at ~985 kB). SSR stays on for these
// dynamic imports on purpose — /chat prerenders with the providers
// mounted, and the sign-in panels inside call usePrivy/useAccount
// during that render. The chunks only load on auth routes, because
// the shell never renders the providers elsewhere.

"use client";

import { createContext, useContext } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

const PrivyProviders = dynamic(
  () => import("@/components/privy/privy-auth").then((m) => m.PrivyProviders),
);
const WalletProviders = dynamic(
  () => import("@/components/wallet/wallet-auth").then((m) => m.WalletProviders),
);

/** Routes whose pages need the wallet/Privy providers. */
const AUTH_ROUTES = ["/chat", "/credits/pay", "/credits/usage", "/credits/admin", "/routines"];

function isAuthRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

const AuthRouteContext = createContext(false);

/** True when the current route mounts the wallet/Privy providers. */
export function useIsAuthRoute(): boolean {
  return useContext(AuthRouteContext);
}

/**
 * Wraps the whole page (header included — the header's sign-in buttons
 * call usePrivy/useAccount, so they must sit inside the providers) in
 * the wallet + Privy providers on auth routes, and renders plain
 * children elsewhere.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  const onAuthRoute = isAuthRoute(usePathname());
  if (!onAuthRoute) {
    return <AuthRouteContext.Provider value={false}>{children}</AuthRouteContext.Provider>;
  }
  return (
    <AuthRouteContext.Provider value={true}>
      <WalletProviders>
        <PrivyProviders>{children}</PrivyProviders>
      </WalletProviders>
    </AuthRouteContext.Provider>
  );
}
