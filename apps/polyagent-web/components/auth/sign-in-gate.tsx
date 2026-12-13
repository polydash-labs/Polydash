// Plain sign-in gate buttons that lazy-load the real panels.
//
// The Privy and Reown/wagmi SDKs are ~840 KiB of wire JS. They used to
// ship in the first-load JS of every app page, so a signed-out visitor
// downloaded both before seeing anything interactive. These gates
// render the same words and the same buttons with no SDK code at all;
// tapping one activates the providers (auth-shell.tsx), which mounts
// the real panel in place of the gate. Hover/focus prefetches the SDK
// chunks so the tap feels instant.
//
// The copy mirrors privy-auth.tsx / wallet-auth.tsx on purpose: the
// gate and the panel it turns into must read as one continuous step,
// not two different sign-ins. Keep them in sync.

"use client";

import dynamic from "next/dynamic";
import { privyEnabled } from "@/lib/privy-config";
import { prefetchAuthSdks, useAuthActivation } from "./auth-shell";

const PrivySignInPanel = dynamic(
  () => import("@/components/privy/privy-auth").then((m) => m.PrivySignInPanel),
  { ssr: false },
);
const WalletSignInPanel = dynamic(
  () => import("@/components/wallet/wallet-auth").then((m) => m.WalletSignInPanel),
  { ssr: false },
);
const PrivyWalletLink = dynamic(
  () => import("@/components/privy/privy-auth").then((m) => m.PrivyWalletLink),
  { ssr: false },
);

// Same public project ID wallet-config.ts reads; read here directly so
// the gate does not import the Reown SDK just to check it exists.
const walletConnectConfigured = (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "").length > 0;

/** Email sign-in: plain gate button until tapped, then the Privy panel. */
export function EmailSignInGate({ onSession }: { onSession: (sessionToken: string) => void }) {
  const { activated, activate } = useAuthActivation();
  if (!privyEnabled) return null;
  if (activated) return <PrivySignInPanel onSession={onSession} />;
  return (
    <div>
      <p>
        No Polyagent session yet. Sign in with email — we&rsquo;ll make you a wallet on
        Robinhood Chain if you don&rsquo;t have one — or open this page from the Polyagent app.
      </p>
      <p>
        <button
          type="button"
          className="btn"
          onClick={activate}
          onMouseEnter={prefetchAuthSdks}
          onFocus={prefetchAuthSdks}
        >
          Continue with email
        </button>
      </p>
      <p>
        Your wallet is made for you when you sign in — locked to your email, and only you can
        open it. Polyagent never sees your key.
      </p>
    </div>
  );
}

/** Wallet sign-in: plain gate button until tapped, then the Reown panel. */
export function WalletSignInGate({ onSession }: { onSession: (sessionToken: string) => void }) {
  const { activated, activate } = useAuthActivation();
  if (!walletConnectConfigured) {
    return (
      <div>
        <p>
          Or sign in with a crypto wallet — MetaMask, Coinbase Wallet, Rainbow, Trust Wallet,
          Ledger, and more, on Robinhood Chain.
        </p>
        <p className="notice">
          Wallet sign-in isn&rsquo;t set up yet — the Polyagent team still needs to add a
          WalletConnect project ID. Email sign-in above still works.
        </p>
      </div>
    );
  }
  if (activated) return <WalletSignInPanel onSession={onSession} />;
  return (
    <div>
      <p>
        Or sign in with a crypto wallet — MetaMask, Coinbase Wallet, Rainbow, Trust Wallet,
        Ledger, and more, on Robinhood Chain.
      </p>
      <p>
        <button
          type="button"
          className="btn"
          onClick={activate}
          onMouseEnter={prefetchAuthSdks}
          onFocus={prefetchAuthSdks}
        >
          Connect Wallet
        </button>
      </p>
    </div>
  );
}

/**
 * Pay-page step-1 wallet link. Needs the Privy provider, which mounts
 * on its own when a session exists (auth-shell.tsx); until then it
 * renders nothing, exactly like the real panel does when there is no
 * Privy wallet to link.
 */
export function PrivyWalletLinkGate({
  sessionToken,
  linked,
  onLinked,
}: {
  sessionToken: string;
  linked: string[];
  onLinked: () => void;
}) {
  const { activated } = useAuthActivation();
  if (!privyEnabled || !activated) return null;
  return <PrivyWalletLink sessionToken={sessionToken} linked={linked} onLinked={onLinked} />;
}
