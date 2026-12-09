// Wallet sign-in via the Reown AppKit modal, mirroring Polypad.
//
// The modal is the Reown AppKit SDK (Jon, Dec 7 — Reown Cloud has
// everything needed, including the SDK). It lists MetaMask, Coinbase
// Wallet, Rainbow, Trust Wallet, Ledger, and the rest via WalletConnect,
// and works on mobile (MetaMask deep link / WalletConnect flow), not
// desktop-only. Robinhood Chain (4663) is the only network.
//
// Sign-in itself is one personal_sign over a server nonce
// (POST /api/credits/wallet-signin/*) — never a transaction signature —
// and lands in the same session as email sign-in, so the balance chip,
// the chat gate, and the pay page all just work. A wallet already linked
// to an account signs into that account; a new wallet creates a
// wallet-only account with the same $5 trial as a new email account.
// Accounts are never auto-merged.
//
// The outer components check `walletConnectConfigured` before mounting
// anything that calls a wagmi/AppKit hook, exactly like the Privy
// components check `privyEnabled`: with no project ID the button and
// panels show an honest "not set up yet" state instead of failing
// silently. The project ID is now set in Vercel (Preview + Production),
// so the modal should work on the Preview deploy.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, useAccount, useDisconnect, useSignMessage, useSwitchChain } from "wagmi";
import { useAppKit } from "@reown/appkit/react";
import { usePrivy } from "@privy-io/react-auth";
import { HOOD_CHAIN_ID } from "@/lib/credits/constants";
import { privyEnabled } from "@/lib/privy-config";
import { truncateAddress } from "@/lib/wallet-display";
import { wagmiAdapter, walletConnectConfigured } from "./wallet-config";
import { shouldAutoSignWallet } from "./wallet-auto-sign";
import {
  SESSION_KEY,
  clearWalletSession,
  getWalletAddress,
  setWalletSession,
  subscribeWalletSession,
} from "./wallet-session";

const queryClient = new QueryClient();

/** Wraps the app in the wagmi providers when the project ID exists; plain passthrough otherwise. */
export function WalletProviders({ children }: { children: React.ReactNode }) {
  if (!walletConnectConfigured || !wagmiAdapter) return <>{children}</>;
  return (
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}

/**
 * The shared wallet sign-in: switch to Robinhood Chain (best effort —
 * the signature proves control on any chain), fetch a nonce, sign it,
 * verify server-side. The caller stores the session; this hook only
 * reports status. Never asks for a transaction signature.
 */
export function useWalletSignIn(onSignedIn: (sessionToken: string, address: string) => void) {
  const { signMessageAsync } = useSignMessage();
  const { switchChainAsync } = useSwitchChain();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const signIn = useCallback(
    async (address: string) => {
      setBusy(true);
      setStatus("");
      try {
        try {
          await switchChainAsync({ chainId: HOOD_CHAIN_ID });
        } catch {
          // Declined or unsupported: the signature still works.
        }
        const nonceRes = await fetch("/api/credits/wallet-signin/nonce", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address }),
        });
        const nonceBody = (await nonceRes.json().catch(() => ({}))) as { error?: string; message?: string };
        if (!nonceRes.ok || typeof nonceBody.message !== "string") {
          setStatus(nonceBody.error ?? "Could not start wallet sign-in. Try again.");
          return;
        }
        let signature: string;
        try {
          signature = await signMessageAsync({ message: nonceBody.message });
        } catch {
          setStatus("The wallet did not sign. Try again when you are ready.");
          return;
        }
        const res = await fetch("/api/credits/wallet-signin/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address, signature }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string; sessionToken?: string };
        if (!res.ok || typeof body.sessionToken !== "string") {
          setStatus(body.error ?? "Wallet sign-in did not work. Try again.");
          return;
        }
        onSignedIn(body.sessionToken, address);
      } catch {
        setStatus("Wallet sign-in did not work. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [signMessageAsync, switchChainAsync, onSignedIn],
  );

  return { status, busy, signIn, setStatus };
}

function HeaderWalletButtonNotConfigured() {
  const [showNote, setShowNote] = useState(false);
  return (
    <span className="header-wallet">
      <button type="button" className="btn" onClick={() => setShowNote((v) => !v)}>
        Connect Wallet
      </button>
      {showNote && (
        <span className="wallet-note" role="status">
          Wallet sign-in isn&rsquo;t set up yet — the Polyagent team still needs to add a
          WalletConnect project ID. Email sign-in still works.
          <button type="button" onClick={() => setShowNote(false)}>
            Dismiss
          </button>
        </span>
      )}
    </span>
  );
}

function HeaderWalletButtonInner({ privyAuthenticated }: { privyAuthenticated: boolean }) {
  const { address, isConnected } = useAccount();
  const { disconnectAsync } = useDisconnect();
  const { open } = useAppKit();
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const attemptedFor = useRef<string | null>(null);
  // Set only by the Connect/Change wallet taps below: auto-sign may
  // run only for a wallet the user just connected in this mount, never
  // for a WalletConnect session restored on page load (Dec 8, 2026 —
  // a restored session fired a signature request on /chat with no
  // wallet tap). See wallet-auto-sign.ts.
  const connectRequested = useRef(false);
  const { status, busy, signIn, setStatus } = useWalletSignIn(
    useCallback((token: string, addr: string) => {
      setWalletSession(token, addr);
      setWalletAddress(addr.toLowerCase());
    }, []),
  );

  useEffect(() => {
    setWalletAddress(getWalletAddress());
    return subscribeWalletSession(() => setWalletAddress(getWalletAddress()));
  }, []);

  // After the modal connects a wallet, sign in with it once — but only
  // when this mount's connection came from the user's own Connect tap.
  // A restored session shows the "Sign in as …" button instead and
  // waits. If the user declines the signature, the button lets them retry.
  useEffect(() => {
    if (walletAddress) return;
    const addr = address;
    if (
      !addr ||
      !shouldAutoSignWallet({
        isConnected,
        address: addr,
        connectRequested: connectRequested.current,
        attemptedFor: attemptedFor.current,
      })
    ) {
      return;
    }
    attemptedFor.current = addr.toLowerCase();
    connectRequested.current = false;
    void signIn(addr);
  }, [isConnected, address, walletAddress, signIn]);

  async function signOut() {
    let token: string | null = null;
    try {
      token = localStorage.getItem(SESSION_KEY);
    } catch {
      token = null;
    }
    if (token) {
      try {
        await fetch("/api/account/session", {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
        });
      } catch {
        // The local sign-out still happens.
      }
    }
    clearWalletSession();
    setWalletAddress(null);
    attemptedFor.current = null;
    connectRequested.current = false;
    try {
      await disconnectAsync();
    } catch {
      // Already disconnected.
    }
  }

  if (walletAddress) {
    return (
      <span className="header-privy">
        <span className="mono">{truncateAddress(walletAddress)}</span>{" "}
        <button type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </span>
    );
  }
  // Signed in by email: stay out of the way — never silently switch accounts.
  if (privyAuthenticated) return null;

  return (
    <span className="header-wallet">
      {isConnected && address ? (
        <>
          <button
            type="button"
            className="btn"
            onClick={() => {
              attemptedFor.current = null;
              void signIn(address);
            }}
            disabled={busy}
          >
            {busy ? "Waiting for your wallet…" : `Sign in as ${truncateAddress(address)}`}
          </button>{" "}
          <button type="button" className="btn" onClick={() => { connectRequested.current = true; void open(); }}>
            Change wallet
          </button>
        </>
      ) : (
        <button type="button" className="btn" onClick={() => { connectRequested.current = true; void open(); }} disabled={busy}>
          Connect Wallet
        </button>
      )}
      {status && (
        <span className="wallet-note" role="status">
          {status}
          <button type="button" onClick={() => setStatus("")}>
            Dismiss
          </button>
        </span>
      )}
    </span>
  );
}

function HeaderWalletButtonWithPrivy() {
  // No `ready` gate here on purpose: the wallet button must never wait
  // on Privy. While Privy is still loading, `authenticated` is false and
  // the button shows; once Privy reports a real email sign-in, it hides.
  // (The Privy token exchange is broken live Dec 7 — "That Privy token
  // uses an unexpected signature" — and wallet sign-in is the way in
  // while it is fixed. The sign-in itself never touches Privy.)
  const { authenticated } = usePrivy();
  return <HeaderWalletButtonInner privyAuthenticated={authenticated} />;
}

/**
 * Header sign-in: "Connect Wallet" next to "Sign in". After wallet
 * sign-in it shows the shortened address + "Sign out", same as email.
 * Hidden while signed in by email.
 */
export function HeaderWalletButton() {
  if (!walletConnectConfigured) return <HeaderWalletButtonNotConfigured />;
  if (!privyEnabled) return <HeaderWalletButtonInner privyAuthenticated={false} />;
  return <HeaderWalletButtonWithPrivy />;
}

function WalletSignInPanelInner({ onSession }: { onSession: (sessionToken: string) => void }) {
  const { address, isConnected } = useAccount();
  const { disconnectAsync } = useDisconnect();
  const { open } = useAppKit();
  const attemptedFor = useRef<string | null>(null);
  // Set only by the Connect Wallet tap below: auto-sign may run only
  // for a wallet the user just connected in this mount, never for a
  // WalletConnect session restored on page load (Dec 8, 2026 — a
  // restored session fired a signature request on /chat with no wallet
  // tap, while Jon was tapping "Continue with email"). See
  // wallet-auto-sign.ts.
  const connectRequested = useRef(false);
  const { status, busy, signIn } = useWalletSignIn(
    useCallback(
      (token: string, addr: string) => {
        setWalletSession(token, addr);
        onSession(token);
      },
      [onSession],
    ),
  );

  // After the modal connects a wallet, sign in with it once — but only
  // when this mount's connection came from the user's own Connect tap.
  // A restored session renders "Sign in with this wallet" below and
  // waits for the tap; it must never pop a signature prompt on its own.
  useEffect(() => {
    const addr = address;
    if (
      !addr ||
      !shouldAutoSignWallet({
        isConnected,
        address: addr,
        connectRequested: connectRequested.current,
        attemptedFor: attemptedFor.current,
      })
    ) {
      return;
    }
    attemptedFor.current = addr.toLowerCase();
    connectRequested.current = false;
    void signIn(addr);
  }, [isConnected, address, signIn]);

  if (isConnected && address) {
    return (
      <div>
        <p>
          Wallet connected: <span className="mono">{truncateAddress(address)}</span>
        </p>
        <p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              attemptedFor.current = null;
              void signIn(address);
            }}
            disabled={busy}
          >
            {busy ? "Waiting for your wallet…" : "Sign in with this wallet"}
          </button>{" "}
          <button type="button" className="btn" onClick={() => void open()}>
            Change wallet
          </button>{" "}
          <button type="button" className="btn" onClick={() => void disconnectAsync()}>
            Disconnect
          </button>
        </p>
        {status && <p className="notice">{status}</p>}
        <p className="muted">One signature proves you own the wallet. It moves no money.</p>
      </div>
    );
  }

  return (
    <div>
      <p>
        Or sign in with a crypto wallet — MetaMask, Coinbase Wallet, Rainbow, Trust Wallet,
        Ledger, and more, on Robinhood Chain.
      </p>
      <p>
        <button type="button" className="btn" onClick={() => { connectRequested.current = true; void open(); }} disabled={busy}>
          Connect Wallet
        </button>
      </p>
      {status && <p className="notice">{status}</p>}
    </div>
  );
}

/**
 * Sign-in-gate wallet option for /chat and /credits/pay: sits next to
 * the email option. When the project ID is missing, the honest state
 * instead of a button that goes nowhere.
 */
export function WalletSignInPanel({ onSession }: { onSession: (sessionToken: string) => void }) {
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
  return <WalletSignInPanelInner onSession={onSession} />;
}
